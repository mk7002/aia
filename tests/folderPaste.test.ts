import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanTypedPath, createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { createTestApp, type TestApp } from './helpers/app';

let t: TestApp;
afterEach(async () => {
  await t?.cleanup();
});

type Res = { ok: boolean; data?: unknown; error?: { message: string } };

describe('pasting a folder path', () => {
  it('accepts paths the way people paste them', () => {
    expect(cleanTypedPath('  "/Users/me/My Project/"  ')).toBe('/Users/me/My Project');
    expect(cleanTypedPath("'/a/b'")).toBe('/a/b');
    expect(cleanTypedPath('/Users/me/My\\ Project')).toBe('/Users/me/My Project');
    expect(cleanTypedPath('file:///Users/me/My%20Project/')).toBe('/Users/me/My Project');
    expect(cleanTypedPath('~/work')).toBe('~/work');
    expect(cleanTypedPath('/')).toBe('/');
  });

  it('uses a pasted folder only after the native confirmation; the picker still works', async () => {
    t = await createTestApp();
    const dir = path.join(t.dir, 'My Project');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(t.dir, 'file.txt'), 'x');
    const asked: string[] = [];
    let answer: 'use' | 'browse' | 'cancel' = 'use';
    const browsed: Array<string | undefined> = [];
    const h = createHandlers(t.app, {
      selectDirectory: async (_title?: string, start?: string) => {
        browsed.push(start);
        return dir;
      },
      confirmDirectory: async (_title: string, d: string) => {
        asked.push(d);
        return answer;
      },
    } as unknown as ShellDeps);
    const invoke = async (c: string, a?: unknown) => (await dispatch(h, t.app.logger, c as never, a as never)) as Res;
    const real = realpathSync(dir);

    // Not yet chosen: adding it as a project is refused.
    expect((await invoke('projects:add', { path: dir })).ok).toBe(false);

    // Pasted with quotes and a trailing slash → confirmed → usable.
    const picked = await invoke('app:selectDirectory', { title: 'Add an existing project', path: `"${dir}/"` });
    expect(picked).toEqual({ ok: true, data: real });
    expect(asked).toEqual([dir]);
    expect((await invoke('projects:add', { path: dir })).ok).toBe(true);

    // Cancel in the native dialog → nothing chosen.
    answer = 'cancel';
    expect((await invoke('app:selectDirectory', { path: dir })).data).toBeNull();

    // "Browse…" in the native dialog opens the picker at that folder.
    answer = 'browse';
    expect((await invoke('app:selectDirectory', { path: dir })).data).toBe(real);
    expect(browsed.at(-1)).toBe(dir);

    // Missing folders and files are explained, without asking.
    const before = asked.length;
    expect((await invoke('app:selectDirectory', { path: path.join(t.dir, 'nope') })).error?.message).toMatch(/no folder at/);
    expect((await invoke('app:selectDirectory', { path: path.join(t.dir, 'file.txt') })).error?.message).toMatch(/is a file/);
    expect(asked.length).toBe(before);

    // Shortcut folders: pasted and confirmed → authorized for FRIDAY to work in.
    answer = 'use';
    const other = path.join(t.dir, 'shortcut-folder');
    mkdirSync(other);
    const sc = await invoke('shortcuts:pickFolder', { path: other });
    expect(sc.data).toBe(realpathSync(other));
    expect(t.app.pathGuard.isAuthorized(realpathSync(other))).toBe(true);

    // ~ is expanded.
    const home = await invoke('app:selectDirectory', { path: '~' });
    expect(home.data).toBe(realpathSync(os.homedir()));
  });
});
