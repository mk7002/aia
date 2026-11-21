import { describe, expect, it } from 'vitest';
import type { NotifyLink } from '../src/shared/types';
import { createNotifier, type NativeNotification } from '../src/main/core/notifier';

function fakeNative(fail: boolean) {
  const shown: string[] = [];
  const clicks: Array<() => void> = [];
  const create = (o: { title: string; body: string }) => {
    const handlers: Record<string, (...a: unknown[]) => void> = {};
    const n: NativeNotification = {
      on: ((ev: string, cb: (...a: unknown[]) => void) => (handlers[ev] = cb)) as NativeNotification['on'],
      show: () => {
        if (fail) handlers.failed?.({}, 'UNErrorDomain error 1');
        else {
          shown.push(o.title);
          clicks.push(() => handlers.click?.());
        }
      },
    };
    return n;
  };
  return { shown, clicks, create };
}

describe('notifications', () => {
  it('uses native notifications when macOS allows them; clicking opens the target', () => {
    const native = fakeNative(false);
    const opened: Array<NotifyLink | undefined> = [];
    const banners: string[] = [];
    const notify = createNotifier({ isSupported: () => true, create: native.create, open: (l) => opened.push(l), fallback: (t) => banners.push(t) });
    notify('Build ready', '/Users/me/app.apk', { route: 'shortcuts', id: 'sc1' });
    expect(native.shown).toEqual(['Build ready']);
    native.clicks[0]!();
    expect(opened).toEqual([{ route: 'shortcuts', id: 'sc1' }]);
    expect(banners).toEqual([]);
  });

  it('falls back to FRIDAY banners (with the same target) when macOS refuses, and keeps using them', () => {
    const native = fakeNative(true);
    const banners: Array<[string, string, NotifyLink | undefined]> = [];
    const logs: string[] = [];
    const notify = createNotifier({ isSupported: () => true, create: native.create, open: () => {}, fallback: (t, b, l) => banners.push([t, b, l]), log: (m) => logs.push(m) });
    notify('Build ready', '/Users/me/app.apk', { route: 'shortcuts', id: 'sc1' });
    notify('Second', 'x');
    expect(banners).toEqual([
      ['Build ready', '/Users/me/app.apk', { route: 'shortcuts', id: 'sc1' }],
      ['Second', 'x', undefined],
    ]);
    expect(logs[0]).toMatch(/UNErrorDomain error 1/);
  });

  it('uses banners directly where native notifications are unsupported, trimming long text', () => {
    const banners: Array<[string, string]> = [];
    const notify = createNotifier({ isSupported: () => false, create: fakeNative(false).create, open: () => {}, fallback: (t, b) => banners.push([t, b]) });
    notify('', 'y'.repeat(500));
    expect(banners[0]![0]).toBe('FRIDAY');
    expect(banners[0]![1]).toHaveLength(240);
  });
});
