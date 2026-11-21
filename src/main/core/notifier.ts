import type { NotifyLink } from '@shared/types';

/** The subset of Electron's Notification that FRIDAY uses (injected so it can be tested). */
export interface NativeNotification {
  on(event: 'click', cb: () => void): unknown;
  on(event: 'failed', cb: (e: unknown, error: string) => void): unknown;
  show(): void;
}

export interface NotifierDeps {
  isSupported: () => boolean;
  create: (opts: { title: string; body: string; silent: boolean }) => NativeNotification;
  /** Open FRIDAY at the notification's target. */
  open: (link?: NotifyLink) => void;
  /** FRIDAY's own banner, used when macOS refuses native notifications. */
  fallback: (title: string, body: string, link?: NotifyLink) => void;
  log?: (message: string) => void;
}

/**
 * Notifications. Electron's native notifications are rejected for unsigned/development builds on
 * recent macOS ("UNErrorDomain error 1"); when that happens FRIDAY shows its own banner instead,
 * which opens FRIDAY at the right place when clicked.
 */
export function createNotifier(d: NotifierDeps): (title: string, body: string, link?: NotifyLink) => void {
  let nativeBroken = false;
  return (titleRaw, bodyRaw, link) => {
    const title = titleRaw.slice(0, 120) || 'FRIDAY';
    const body = bodyRaw.slice(0, 240);
    if (nativeBroken || !d.isSupported()) return d.fallback(title, body, link);
    const n = d.create({ title, body, silent: false });
    n.on('click', () => d.open(link));
    n.on('failed', (_e, error) => {
      nativeBroken = true;
      d.log?.(`macOS notifications unavailable (${error}); using FRIDAY's own banners.`);
      d.fallback(title, body, link);
    });
    n.show();
  };
}
