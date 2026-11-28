import { promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Notification, safeStorage, screen, session, shell, type IpcMainInvokeEvent } from 'electron';
import { EVENT_CHANNEL, IPC_CHANNELS } from '@shared/ipc';
import type { NotifyLink, AgentEvent } from '@shared/types';
import { DEFAULT_DATA_DIR, expandHome } from './core/paths';
import { SafeStorageCredentialStore } from './credentials/credentialStore';
import { FridayApp } from './services/app';
import { createHandlers } from './ipc/handlers';
import { dispatch } from './ipc/dispatch';
import { resolveLoginShellPath } from './projects/toolchains';
import { inspectDataFolder } from './backup/dataFolder';
import { ChipLibrary } from './chips/chipLibrary';
import { ChipService } from './chips/chipService';
import { createNotifier } from './core/notifier';
import { BannerManager, bannerRendererFile } from './banners';
import os from 'node:os';

const isDev = !app.isPackaged && !!process.env.ELECTRON_RENDERER_URL;
const CSP = [
  "default-src 'self'",
  `script-src 'self'${isDev ? " 'unsafe-inline'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? ' ws: http://localhost:*' : ''}`,
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ');

let mainWindow: BrowserWindow | null = null;
let chips: ChipService | null = null;
/** The loaded chip's app. Always read through `chips` so a chip swap is picked up everywhere. */
const current = (): FridayApp | null => chips?.app ?? null;

function bootstrapFile(): string {
  return path.join(app.getPath('userData'), 'bootstrap.json');
}

/** Data dir resolution: FRIDAY_DATA_DIR env → bootstrap.json (set in Settings or at first launch) → null (not chosen yet). */
function configuredDataDir(): string | null {
  if (process.env.FRIDAY_DATA_DIR) return path.resolve(expandHome(process.env.FRIDAY_DATA_DIR));
  try {
    const b = JSON.parse(readFileSync(bootstrapFile(), 'utf8')) as { dataDir?: string };
    if (b.dataDir) return path.resolve(expandHome(b.dataDir));
  } catch {
    /* not chosen */
  }
  return null;
}

async function saveDataDir(dir: string): Promise<void> {
  await fs.mkdir(path.dirname(bootstrapFile()), { recursive: true });
  await fs.writeFile(bootstrapFile(), JSON.stringify({ dataDir: dir }, null, 2));
}

/** On the very first launch, ask where FRIDAY should keep its memory and data. */
async function resolveDataDir(): Promise<string> {
  const configured = configuredDataDir();
  if (configured) return configured;
  const existing = await fs.access(DEFAULT_DATA_DIR).then(
    () => true,
    () => false,
  );
  if (existing) return DEFAULT_DATA_DIR; // an earlier installation already uses ~/FRIDAY
  for (;;) {
    const { response } = await dialog.showMessageBox({
      type: 'question',
      title: 'Welcome to FRIDAY',
      message: 'Where should FRIDAY keep its memory and data?',
      detail:
        'FRIDAY stores memory (Markdown), settings, conversations and its workspace in one folder you own — plain files you can copy to another Mac at any time.\n\n' +
        'Recommended: a local folder. To protect against losing this Mac, turn on automatic backups to iCloud Drive or an external disk later (Memory → Backup & restore). ' +
        'If you choose a folder that already contains FRIDAY data (for example from another Mac), FRIDAY uses it.',
      buttons: ['Use ~/FRIDAY (recommended)', 'Choose a folder…'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 0) break;
    const picked = await dialog.showOpenDialog({ title: 'Choose a folder for FRIDAY’s data', properties: ['openDirectory', 'createDirectory'] });
    const chosen = picked.canceled ? null : picked.filePaths[0];
    if (!chosen) continue;
    const info = await inspectDataFolder(chosen, DEFAULT_DATA_DIR);
    if (info.problem) {
      await dialog.showMessageBox({ type: 'warning', message: 'That folder can’t be used', detail: info.problem, buttons: ['OK'] });
      continue;
    }
    if (info.cloudSynced) {
      const { response: r } = await dialog.showMessageBox({
        type: 'warning',
        message: 'This folder is synced by a cloud service',
        detail: 'Sync services can corrupt FRIDAY’s live database while it is open. Use a local folder for FRIDAY’s data and point automatic backups at the cloud folder instead.',
        buttons: ['Choose another folder', 'Use it anyway'],
        defaultId: 0,
        cancelId: 0,
      });
      if (r === 0) continue;
    }
    await saveDataDir(info.proposedDataDir);
    return info.proposedDataDir;
  }
  await saveDataDir(DEFAULT_DATA_DIR);
  return DEFAULT_DATA_DIR;
}

let quickWindow: BrowserWindow | null = null;

function anyWindowFocused(): boolean {
  return BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isFocused());
}

/** Bring FRIDAY forward and open the notification's target. */
function openLink(link?: NotifyLink): void {
  showMain();
  if (link && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(EVENT_CHANNEL, { type: 'ui_command', command: 'navigate', link } satisfies AgentEvent);
}

const banners = new BannerManager({
  preload: path.join(__dirname, '../preload/index.js'),
  rendererUrl: isDev ? process.env.ELECTRON_RENDERER_URL! : null,
  rendererFile: bannerRendererFile(__dirname),
  open: openLink,
  sound: () => !!chips?.app?.settings.get().experience.notifications,
});

const postNotification = createNotifier({
  // FRIDAY_FORCE_BANNERS=1 always uses FRIDAY's own banners (used by the end-to-end tests).
  isSupported: () => process.env.FRIDAY_FORCE_BANNERS !== '1' && Notification.isSupported(),
  create: (o) => new Notification(o),
  open: openLink,
  fallback: (t, b, link) => banners.show(t, b, link),
  log: (m) => chips?.app?.logger.warn('system', 'notifications.fallback', m),
});

/** Notification (respects Settings → Experience → Notifications). Clicking it opens `link` in FRIDAY. */
function notify(title: string, body: string, link?: NotifyLink): void {
  if (!chips?.app?.settings.get().experience.notifications) return;
  postNotification(title, body, link);
}

/** Broadcast agent events to every FRIDAY window; notify when work needs the user while FRIDAY is in the background. */
function sendEvent(e: AgentEvent): void {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(EVENT_CHANNEL, e);
  if (anyWindowFocused()) return;
  const name = chips?.app?.chip.name ?? 'FRIDAY';
  if (e.type === 'approval_requested') notify(`${name} needs your approval`, e.approval.summary, e.conversationId ? { route: 'chat', id: e.conversationId } : { route: 'tasks' });
  else if (e.type === 'run_finished' && e.status === 'complete') notify(`${name} finished`, 'Your request is complete.', { route: 'chat', id: e.conversationId });
  else if (e.type === 'run_finished' && e.status === 'error') notify(`${name} hit a problem`, e.error?.message ?? 'The request failed.', { route: 'chat', id: e.conversationId });
}

function showMain(conversationId?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (conversationId) mainWindow.webContents.send(EVENT_CHANNEL, { type: 'ui_command', command: 'open_conversation', conversationId } satisfies AgentEvent);
}

function createQuickWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 760,
    height: 480,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    hasShadow: true,
    vibrancy: 'hud',
    visualEffectState: 'active',
    title: 'FRIDAY Quick Ask',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.on('blur', () => {
    if (!win.webContents.isDevToolsOpened()) win.hide();
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  if (isDev) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL!}#quick`);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: 'quick' });
  return win;
}

/** Show (or toggle) the floating Quick Ask HUD on the display under the cursor. */
function quickAsk(show?: boolean): void {
  if (!quickWindow || quickWindow.isDestroyed()) quickWindow = createQuickWindow();
  if (quickWindow.isVisible() && show !== true) {
    quickWindow.hide();
    return;
  }
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { x, y, width, height } = display.workArea;
  const [w] = quickWindow.getSize() as [number, number];
  quickWindow.setPosition(Math.round(x + (width - w) / 2), Math.round(y + height * 0.18));
  quickWindow.show();
  quickWindow.focus();
}

let registeredShortcut = '';
function applyShortcut(): void {
  const wanted = chips?.app?.settings.get().experience.quickAskShortcut ?? '';
  if (wanted === registeredShortcut) return;
  if (registeredShortcut) globalShortcut.unregister(registeredShortcut);
  registeredShortcut = '';
  if (!wanted) return;
  try {
    if (globalShortcut.register(wanted, () => quickAsk())) registeredShortcut = wanted;
    else chips?.app?.logger.warn('system', 'shortcut.unavailable', `The Quick Ask shortcut ${wanted} is used by another app. Choose another in Settings → Experience.`);
  } catch (err) {
    chips?.app?.logger.warn('system', 'shortcut.invalid', `Invalid Quick Ask shortcut ${wanted}: ${(err as Error).message}`);
  }
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  if (isDev) return url.startsWith(process.env.ELECTRON_RENDERER_URL!);
  return url.startsWith('file://') && url.includes(`${path.sep}renderer${path.sep}index.html`.replace(/\\/g, '/'));
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    backgroundColor: '#0b0d12',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    title: 'FRIDAY',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => app.quit()); // the hidden Quick Ask window must not keep FRIDAY alive
  win.on('page-title-updated', (e) => e.preventDefault()); // keep "<chip> — FRIDAY"
  // Never navigate away from the app or open new windows; external links go to the browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  if (isDev) void win.loadURL(process.env.ELECTRON_RENDERER_URL!);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  return win;
}

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  await app.whenReady();

  // Apps launched from Finder get a minimal PATH; adopt the login shell's PATH for toolchains.
  try {
    const loginPath = await resolveLoginShellPath();
    if (loginPath) process.env.PATH = Array.from(new Set([...loginPath.split(':'), ...(process.env.PATH ?? '').split(':')])).filter(Boolean).join(':');
  } catch {
    /* keep inherited PATH */
  }

  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [CSP] } });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  const library = new ChipLibrary(path.join(app.getPath('userData'), 'chips.json'));
  await library.load();
  // The last loaded chip wins over the legacy bootstrap entry (FRIDAY_DATA_DIR still overrides both).
  const dataDir = process.env.FRIDAY_DATA_DIR ? await resolveDataDir() : (library.active ?? (await resolveDataDir()));
  const credentials = new SafeStorageCredentialStore(path.join(app.getPath('userData'), 'credentials.json'), safeStorage);
  const createApp = (dir: string, chipName?: string) =>
    FridayApp.create({
      dataDir: dir,
      chipName,
      appVersion: app.getVersion(),
      credentials,
      envApiKey: process.env.ANTHROPIC_API_KEY ?? null,
      emit: sendEvent,
      notify,
      desktop: {
        openPath: async (p) => {
          const err = await shell.openPath(p);
          if (err) throw new Error(err);
        },
        openExternal: (url) => shell.openExternal(url),
        revealPath: (p) => shell.showItemInFolder(p),
        readClipboard: () => clipboard.readText(),
        writeClipboard: (t) => clipboard.writeText(t),
      },
      versions: { electron: process.versions.electron, node: process.versions.node },
    });
  chips = new ChipService({
    library,
    createApp,
    defaultChipsDir: process.env.FRIDAY_CHIPS_DIR ? path.resolve(expandHome(process.env.FRIDAY_CHIPS_DIR)) : path.join(os.homedir(), 'FRIDAY-Chips'),
    onLoaded: (loaded) => {
      // Give the IPC reply time to reach the renderer, then reload the UI for the new mind.
      setTimeout(() => {
        mainWindow?.setTitle(`${loaded.chip.name} — FRIDAY`);
        mainWindow?.webContents.reload();
      }, 150);
    },
  });
  try {
    await chips.start(dataDir);
  } catch (err) {
    dialog.showErrorBox('FRIDAY could not start', `FRIDAY failed to open its data directory (${dataDir}).\n\n${(err as Error).message}\n\nCheck that the directory is writable, or set FRIDAY_DATA_DIR to another location.`);
    app.quit();
    return;
  }

  // Handlers always talk to the currently loaded chip.
  const appProxy = new Proxy({} as FridayApp, {
    get: (_t, key) => {
      const target = current()!;
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  const handlers = createHandlers(appProxy, {
    selectDirectory: async (title, defaultPath) => {
      const r = await dialog.showOpenDialog(mainWindow!, { title: title ?? 'Choose a folder', defaultPath, properties: ['openDirectory', 'createDirectory'] });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    confirmDirectory: async (title, dir) => {
      const r = await dialog.showMessageBox(mainWindow!, {
        type: 'question',
        message: 'Use this folder?',
        detail: `${dir}\n\n${title}`,
        buttons: ['Use this folder', 'Browse…', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
      });
      return (['use', 'browse', 'cancel'] as const)[r.response] ?? 'cancel';
    },
    selectFiles: async () => {
      const r = await dialog.showOpenDialog(mainWindow!, { title: 'Attach files', properties: ['openFile', 'multiSelections'] });
      return r.canceled ? [] : r.filePaths;
    },
    selectArchive: async () => {
      const r = await dialog.showOpenDialog(mainWindow!, { title: 'Choose a FRIDAY backup', properties: ['openFile'], filters: [{ name: 'FRIDAY backup', extensions: ['gz', 'tgz', 'tar'] }] });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    openPath: async (p) => {
      const err = await shell.openPath(p);
      if (err) throw new Error(err);
    },
    openExternal: (url) => shell.openExternal(url),
    writeClipboard: (text) => clipboard.writeText(text),
    showItemInFolder: (p) => shell.showItemInFolder(p),
    banner: (action, id) => (action === 'click' ? banners.click(id) : banners.close(id)),
    setDataDir: async (dir) => {
      await saveDataDir(dir);
      await chips!.replaceActivePath(dir);
    },
    relaunch: () => {
      app.relaunch();
      app.quit();
    },
    quickAsk,
    showMain,
    selectImportSource: async (source) => {
      const r =
        source === 'claude-code'
          ? await dialog.showOpenDialog(mainWindow!, { title: 'Choose your Claude Code folder (~/.claude)', defaultPath: path.join(os.homedir(), '.claude'), properties: ['openDirectory', 'showHiddenFiles'] })
          : await dialog.showOpenDialog(mainWindow!, { title: 'Choose your Claude data export (.zip from Claude, or its folder)', properties: ['openFile', 'openDirectory'], filters: [{ name: 'Claude export', extensions: ['zip', 'json'] }] });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
  }, chips);

  for (const channel of IPC_CHANNELS) {
    ipcMain.handle(channel, async (event, req: unknown) => {
      if (!isTrustedSender(event)) return { ok: false, error: { category: 'permission', message: 'Untrusted sender', retryable: false } };
      const result = await dispatch(handlers, current()!.logger, channel, req);
      if (channel === 'settings:update' || channel === 'chips:load') setTimeout(applyShortcut, 300);
      return result;
    });
  }

  mainWindow = createWindow();
  mainWindow.setTitle(`${current()!.chip.name} — FRIDAY`);
  applyShortcut();

  // Automatic backups: check shortly after launch, then hourly. Due-ness is decided by the settings.
  const autoBackup = () => void current()?.runAutoBackup().catch(() => undefined);
  setTimeout(autoBackup, 60_000);
  setInterval(autoBackup, 60 * 60_000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
}

app.on('window-all-closed', () => {
  app.quit();
});

app.on('will-quit', () => globalShortcut.unregisterAll());

let quitting = false;
app.on('before-quit', (e) => {
  const loaded = current();
  if (quitting || !loaded) return;
  e.preventDefault();
  quitting = true;
  loaded
    .close()
    .catch(() => undefined)
    .finally(() => app.quit());
});

void main();
