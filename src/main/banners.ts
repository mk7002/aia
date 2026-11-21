import { execFile } from 'node:child_process';
import path from 'node:path';
import { BrowserWindow, screen } from 'electron';
import type { NotifyLink } from '@shared/types';

const WIDTH = 372;
const HEIGHT = 92;
const GAP = 10;
const MARGIN = 14;
const MAX = 4;

interface Banner {
  id: string;
  win: BrowserWindow;
  link?: NotifyLink;
  timer: NodeJS.Timeout;
}

/**
 * FRIDAY's own notification banners: small always-on-top windows in the top-right corner of the
 * screen under the pointer, stacked, sliding in like macOS banners. Clicking one opens FRIDAY at
 * the notification's target. They never take keyboard focus from the app you're using.
 */
export class BannerManager {
  private banners: Banner[] = [];
  private seq = 0;

  constructor(
    private readonly o: {
      preload: string;
      rendererUrl: string | null;
      rendererFile: string;
      open: (link?: NotifyLink) => void;
      sound: () => boolean;
    },
  ) {}

  show(title: string, body: string, link?: NotifyLink): void {
    while (this.banners.length >= MAX) this.close(this.banners[0]!.id);
    const id = `b${++this.seq}`;
    const win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      title: 'FRIDAY notification',
      webPreferences: { preload: this.o.preload, contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const query = { id, t: title, b: body };
    if (this.o.rendererUrl) void win.loadURL(`${this.o.rendererUrl}?${new URLSearchParams(query).toString()}#banner`);
    else void win.loadFile(this.o.rendererFile, { hash: 'banner', query });
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    // Safety net: the banner hides itself after ~7 s (longer while hovered).
    const timer = setTimeout(() => this.close(id), 60_000);
    this.banners.push({ id, win, link, timer });
    win.on('closed', () => this.forget(id));
    this.layout();
    if (this.o.sound()) execFile('/usr/bin/afplay', ['-v', '0.5', '/System/Library/Sounds/Glass.aiff'], () => undefined);
  }

  click(id: string): void {
    const b = this.banners.find((x) => x.id === id);
    if (!b) return;
    this.close(id);
    this.o.open(b.link);
  }

  close(id: string): void {
    const b = this.banners.find((x) => x.id === id);
    if (!b) return;
    clearTimeout(b.timer);
    this.forget(id);
    if (!b.win.isDestroyed()) b.win.destroy();
    this.layout();
  }

  closeAll(): void {
    for (const b of [...this.banners]) this.close(b.id);
  }

  private forget(id: string): void {
    this.banners = this.banners.filter((x) => x.id !== id);
  }

  /** Newest on top, stacked downwards, on the display under the pointer. */
  private layout(): void {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    [...this.banners].reverse().forEach((b, i) => {
      if (b.win.isDestroyed()) return;
      b.win.setBounds({ x: Math.round(area.x + area.width - WIDTH - MARGIN), y: Math.round(area.y + MARGIN + i * (HEIGHT + GAP)), width: WIDTH, height: HEIGHT });
    });
  }
}

export const bannerRendererFile = (dir: string) => path.join(dir, '../renderer/index.html');
