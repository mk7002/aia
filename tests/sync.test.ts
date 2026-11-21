import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/shared/types';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { createTestApp, type TestApp } from './helpers/app';
import { tempDir } from './helpers/env';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
const dir = (p: string) => {
  const t = tempDir(p);
  cleanups.push(t.cleanup);
  return t.dir;
};
async function app(): Promise<TestApp> {
  const notes: Array<[string, string]> = [];
  const t = await createTestApp({ notify: (a, b) => notes.push([a, b]) });
  cleanups.push(t.cleanup);
  (t as TestApp & { notes: typeof notes }).notes = notes;
  return t;
}
const line = (o: object) => JSON.stringify(o);
const userLine = (sid: string, text: string, ts: string) => line({ type: 'user', sessionId: sid, cwd: '/Users/me/work/app', timestamp: ts, message: { role: 'user', content: text } });
const asstLine = (sid: string, text: string, ts: string) => line({ type: 'assistant', sessionId: sid, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text }] } });

/** Set an mtime explicitly: filesystems with coarse timestamps would otherwise hide quick rewrites. */
async function writeAt(file: string, content: string, mtimeSec: number) {
  await fs.writeFile(file, content);
  await fs.utimes(file, mtimeSec, mtimeSec);
}

describe('Claude Code live sync', () => {
  it('adds new sessions, refreshes grown ones, re-reads only changed files and updates notes', async () => {
    const t = await app();
    const home = dir('friday-sync-cc-');
    const proj = path.join(home, 'projects', '-Users-me-work-app');
    await fs.mkdir(path.join(proj, 'memory'), { recursive: true });
    await writeAt(path.join(proj, 'a.jsonl'), [userLine('a', 'Set up Vite please', '2026-11-01T10:00:00Z'), asstLine('a', 'Done.', '2026-11-01T10:00:05Z')].join('\n'), 1_000_000);
    await fs.writeFile(path.join(proj, 'memory', 'notes.md'), 'Uses Vite.\n');
    await t.app.settings.update({ sync: { claudeCode: { enabled: true, dir: home } } });

    const first = await t.app.sync.syncClaudeCode('auto');
    expect(first).toMatchObject({ imported: 1, updated: 0, docs: 1, error: null });
    expect(t.app.sync.status().claudeCode).toMatchObject({ enabled: true, trackedSessions: 1 });

    // Nothing changed: nothing re-read, nothing recorded in history for an auto run.
    const histLen = t.app.sync.history().length;
    expect(await t.app.sync.syncClaudeCode('auto')).toMatchObject({ imported: 0, updated: 0, docs: 0 });
    expect(t.app.sync.history()).toHaveLength(histLen);

    // The session continued, a new one started, and a memory note changed.
    await writeAt(path.join(proj, 'a.jsonl'), [userLine('a', 'Set up Vite please', '2026-11-01T10:00:00Z'), asstLine('a', 'Done.', '2026-11-01T10:00:05Z'), userLine('a', 'Now add Vitest', '2026-11-02T09:00:00Z'), asstLine('a', 'Added Vitest.', '2026-11-02T09:00:04Z')].join('\n'), 1_000_100);
    await writeAt(path.join(proj, 'b.jsonl'), [userLine('b', 'Write a README', '2026-11-03T10:00:00Z'), asstLine('b', 'Here it is.', '2026-11-03T10:00:03Z')].join('\n'), 1_000_200);
    await fs.writeFile(path.join(proj, 'memory', 'notes.md'), 'Uses Vite and Vitest.\n');
    t.app.kv.set(`distilled:${t.app.conversations.imported(10)[0]!.id}`, true);
    const events: AgentEvent[] = t.events;
    const second = await t.app.sync.syncClaudeCode('auto');
    expect(second).toMatchObject({ imported: 1, updated: 1, docs: 1 });
    const convs = t.app.conversations.imported(10);
    expect(convs).toHaveLength(2);
    const a = convs.find((c) => c.title.startsWith('Set up Vite'))!;
    expect(t.app.conversations.messages(a.id).map((m) => m.text)).toEqual(['Set up Vite please', 'Done.', 'Now add Vitest', 'Added Vitest.']);
    // Grown conversations are searchable (FTS kept in step) and queued for distillation again.
    expect(t.app.conversations.searchMessages('Vitest', 5).length).toBeGreaterThan(0);
    expect(t.app.kv.get(`distilled:${a.id}`)).toBeNull();
    expect(await t.app.store.readOptional('knowledge/imported/claude-code/work-app/notes.md')).toContain('Vite and Vitest');
    expect(events.some((e) => e.type === 'sync_completed' && e.run.updated === 1)).toBe(true);
  });

  it('records an error for a folder that is not ~/.claude', async () => {
    const t = await app();
    await t.app.settings.update({ sync: { claudeCode: { enabled: true, dir: dir('friday-notcc-') } } });
    const r = await t.app.sync.syncClaudeCode('manual');
    expect(r.error).toMatch(/not a Claude Code data folder/);
    expect(t.app.sync.history()[0]!.error).toBe(r.error);
  });

  it('tick() runs only when enabled and due', async () => {
    const t = await app();
    const home = dir('friday-sync-tick-');
    await fs.mkdir(path.join(home, 'projects', 'p'), { recursive: true });
    await t.app.sync.tick();
    expect(t.app.sync.status().claudeCode.lastRunAt).toBeNull();
    await t.app.settings.update({ sync: { claudeCode: { enabled: true, dir: home, intervalMinutes: 15 } } });
    await t.app.sync.tick();
    const last = t.app.sync.status().claudeCode.lastRunAt;
    expect(last).not.toBeNull();
    await t.app.sync.tick(); // not due again yet
    expect(t.app.sync.status().claudeCode.lastRunAt).toBe(last);
  });
});

describe('claude.ai export watching', () => {
  async function exportZip(into: string, name: string, convs: object[]) {
    const src = dir('friday-exp-src-');
    await fs.writeFile(path.join(src, 'conversations.json'), JSON.stringify(convs));
    execFileSync('/usr/bin/zip', ['-qr', path.join(into, name), '.'], { cwd: src });
    const old = Date.now() / 1000 - 120; // finished downloading
    await fs.utimes(path.join(into, name), old, old);
  }
  const conv = (id: string, msgs: string[]) => ({ uuid: id, name: `Chat ${id}`, created_at: '2026-10-01T00:00:00Z', chat_messages: msgs.map((text, i) => ({ sender: i % 2 ? 'assistant' : 'human', text, created_at: `2026-10-01T00:0${i}:00Z` })) });

  it('imports each new export once, merges newer exports, and ignores other zips and partial downloads', async () => {
    const t = await app();
    const downloads = dir('friday-dl-');
    await t.app.settings.update({ sync: { claudeAi: { enabled: true, watchDir: downloads } } });
    // Unrelated zip and an in-progress download.
    const other = dir('friday-other-');
    await fs.writeFile(path.join(other, 'photo.txt'), 'x');
    execFileSync('/usr/bin/zip', ['-qr', path.join(downloads, 'photos.zip'), '.'], { cwd: other });
    await fs.utimes(path.join(downloads, 'photos.zip'), Date.now() / 1000 - 120, Date.now() / 1000 - 120);
    await exportZip(downloads, 'data-1.zip', [conv('x', ['hello', 'hi'])]);

    let runs = await t.app.sync.scanClaudeAi('auto');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ file: 'data-1.zip', imported: 1, error: null });
    expect((t as TestApp & { notes: Array<[string, string]> }).notes[0]![1]).toMatch(/1 new and 0 updated conversations from data-1.zip/);
    expect(await t.app.sync.scanClaudeAi('auto')).toHaveLength(0); // already seen

    // A later export: one conversation continued, one new.
    await exportZip(downloads, 'data-2.zip', [conv('x', ['hello', 'hi', 'more?', 'sure']), conv('y', ['new chat', 'ok'])]);
    // Still downloading (just modified): skipped this time.
    await fs.writeFile(path.join(downloads, 'data-3.zip'), 'partial');
    runs = await t.app.sync.scanClaudeAi('auto');
    expect(runs.map((r) => [r.file, r.imported, r.updated])).toEqual([['data-2.zip', 1, 1]]);
    expect(t.app.conversations.imported(10)).toHaveLength(2);
    expect(t.app.sync.status().claudeAi).toMatchObject({ enabled: true, lastFile: 'data-2.zip' });
  });
});

describe('sync IPC', () => {
  it('only accepts sync folders chosen in a picker and runs on demand', async () => {
    const t = await app();
    const home = dir('friday-sync-ipc-');
    await fs.mkdir(path.join(home, 'projects'), { recursive: true });
    const h = createHandlers(t.app, { selectImportSource: async () => home, selectDirectory: async () => home } as unknown as ShellDeps);
    const invoke = (c: string, arg?: unknown) => dispatch(h, t.app.logger, c as never, arg as never) as Promise<{ ok: boolean; data?: unknown; error?: { message: string } }>;

    const denied = await invoke('settings:update', { sync: { claudeCode: { enabled: true, dir: home } } });
    expect(denied.ok).toBe(false);
    expect(denied.error!.message).toMatch(/folder picker/);
    await invoke('import:selectSource', { source: 'claude-code' });
    expect((await invoke('settings:update', { sync: { claudeCode: { enabled: true, dir: home } } })).ok).toBe(true);
    expect((await invoke('settings:update', { sync: { claudeAi: { enabled: true, watchDir: '/etc' } } })).ok).toBe(false);
    const st = await invoke('sync:run', { source: 'claude-code' });
    expect(st.ok).toBe(true);
    expect((st.data as { claudeCode: { lastRunAt: string | null } }).claudeCode.lastRunAt).not.toBeNull();
    expect((await invoke('sync:run', { source: 'nope' })).ok).toBe(false);
  });
});
