import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectDataFolder, isCloudSynced } from '../src/main/backup/dataFolder';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { createTestApp, type TestApp } from './helpers/app';
import { tempDir } from './helpers/env';

const apps: TestApp[] = [];
const dirs: Array<() => void> = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.cleanup();
  while (dirs.length) dirs.pop()!();
});
async function app(opts: Parameters<typeof createTestApp>[0] = {}) {
  const a = await createTestApp(opts);
  apps.push(a);
  return a;
}
function scratch(): string {
  const d = tempDir('friday-folder-');
  dirs.push(d.cleanup);
  return realpathSync(d.dir); // macOS: /var → /private/var
}

describe('inspectDataFolder', () => {
  it('uses an empty folder directly and a subfolder of a non-empty one', async () => {
    const root = scratch();
    const empty = path.join(root, 'empty');
    mkdirSync(empty);
    expect((await inspectDataFolder(empty, '/nonexistent/FRIDAY')).proposedDataDir).toBe(empty);
    const busy = path.join(root, 'Documents');
    mkdirSync(busy);
    writeFileSync(path.join(busy, 'notes.txt'), 'x');
    const info = await inspectDataFolder(busy, '/nonexistent/FRIDAY');
    expect(info.proposedDataDir).toBe(path.join(busy, 'FRIDAY'));
    expect(info.problem).toBeNull();
  });

  it('recognises existing FRIDAY data and rejects unsafe choices', async () => {
    const t = await app();
    const current = t.app.paths.root;
    expect((await inspectDataFolder(current, '/somewhere/else')).hasFridayData).toBe(true);
    expect((await inspectDataFolder(current, current)).problem).toMatch(/already FRIDAY’s data folder/);
    expect((await inspectDataFolder(path.join(current, 'workspace'), current)).problem).toMatch(/inside the current data folder/);
    // Choosing the parent resolves to <parent>/FRIDAY, i.e. the current folder itself.
    expect((await inspectDataFolder(path.dirname(current), current)).problem).toMatch(/already FRIDAY’s data folder/);
  });

  it('flags cloud-synced folders', () => {
    expect(isCloudSynced('/Users/me/Library/Mobile Documents/com~apple~CloudDocs/FRIDAY')).toBe(true);
    expect(isCloudSynced('/Users/me/Library/CloudStorage/Dropbox/FRIDAY')).toBe(true);
    expect(isCloudSynced('/Users/me/FRIDAY')).toBe(false);
  });
});

describe('moving the data folder', () => {
  it('copies all data, verifies it, keeps the original, and boots from the new folder', async () => {
    const t = await app();
    await t.app.memory.save('Release builds use the CI keystore', 'decision');
    const c = t.app.conversations.create('Signing');
    t.app.conversations.addMessage({ conversationId: c.id, role: 'user', text: 'How are builds signed?', status: 'complete', taskId: null });
    writeFileSync(path.join(t.app.workspaceDir(), 'project-file.txt'), 'workspace content');

    const target = path.join(scratch(), 'NewHome');
    mkdirSync(target);
    const r = await t.app.relocateData(target, 'copy');
    expect(r).toEqual({ newDataDir: target, copied: true });
    expect(readFileSync(path.join(target, 'brain', 'MEMORY.md'), 'utf8')).toContain('Release builds use the CI keystore');
    expect(readFileSync(path.join(target, 'workspace', 'project-file.txt'), 'utf8')).toBe('workspace content');
    // The original is untouched and the running app still works.
    expect(readFileSync(path.join(t.app.paths.brain, 'MEMORY.md'), 'utf8')).toContain('Release builds use the CI keystore');
    expect(t.app.conversations.list()).toHaveLength(1);

    const moved = await app({ dataDir: target });
    expect(moved.app.memory.list().map((m) => m.content)).toContain('Release builds use the CI keystore');
    expect(moved.app.conversations.searchMessages('builds signed').length).toBeGreaterThan(0);
  });

  it('switches to a folder that already holds FRIDAY data and refuses to overwrite it with a copy', async () => {
    const other = await app();
    await other.app.memory.save('Data from the other Mac', 'fact');
    const t = await app();
    await expect(t.app.relocateData(other.app.paths.root, 'copy')).rejects.toThrow(/already contains FRIDAY data/);
    const r = await t.app.relocateData(other.app.paths.root, 'switch');
    expect(r).toEqual({ newDataDir: realpathSync(other.app.paths.root), copied: false });
    expect(readFileSync(path.join(other.app.paths.brain, 'MEMORY.md'), 'utf8')).toContain('Data from the other Mac');
  });
});

describe('automatic backups', () => {
  it('writes verified backups to the chosen folder, honours the schedule, and prunes old ones', async () => {
    const t = await app();
    const dir = path.join(scratch(), 'iCloud-like');
    await t.app.memory.save('Remember me in the backup', 'fact');
    await t.app.settings.update({ backup: { autoBackupDir: dir, frequency: 'daily', keep: 2 } });

    let status = await t.app.runAutoBackup();
    expect(status.lastBackupAt).not.toBeNull();
    expect(status.lastError).toBeNull();
    expect(status.backups).toHaveLength(1);
    expect((await t.app.backups.validate(status.backups[0]!.path)).valid).toBe(true);

    status = await t.app.runAutoBackup(); // not due again yet
    expect(status.backups).toHaveLength(1);
    expect(new Date(status.nextDueAt!).getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);

    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 5));
      status = await t.app.runAutoBackup(true);
    }
    expect(status.backups).toHaveLength(2);
    expect(readdirSync(dir).some((n) => n.endsWith('.partial'))).toBe(false);
  });

  it('does nothing when off unless forced, and records failures', async () => {
    const t = await app();
    const dir = path.join(scratch(), 'backups');
    await t.app.settings.update({ backup: { autoBackupDir: dir, frequency: 'off' } });
    expect((await t.app.runAutoBackup()).backups).toHaveLength(0);
    expect((await t.app.runAutoBackup(true)).backups).toHaveLength(1);

    const blocker = path.join(scratch(), 'not-a-dir');
    writeFileSync(blocker, 'file');
    await t.app.settings.update({ backup: { autoBackupDir: path.join(blocker, 'sub'), frequency: 'daily' } });
    const failed = await t.app.runAutoBackup();
    expect(failed.lastError).toBeTruthy();
    expect(t.app.activity.list({ search: 'Automatic backup failed' })).toHaveLength(1);
  });
});

describe('IPC rules for folders', () => {
  const shell = (selected: string | null): ShellDeps & { relaunched: number; dataDir: string | null } => {
    const s = {
      relaunched: 0,
      dataDir: null as string | null,
      selectDirectory: async () => selected,
      selectFiles: async () => [],
      selectArchive: async () => null,
      openPath: async () => undefined,
      openExternal: async () => undefined,
      setDataDir: async (p: string) => {
        s.dataDir = p;
      },
      relaunch: () => {
        s.relaunched++;
      },
    };
    return s;
  };

  it('requires folders to come from the picker and keeps backups outside the data folder', async () => {
    const t = await app();
    const picked = path.join(scratch(), 'picked');
    mkdirSync(picked);
    const sh = shell(picked);
    const h = createHandlers(t.app, sh);
    const notPicked = await dispatch(h, t.app.logger, 'settings:update', { backup: { autoBackupDir: '/tmp/somewhere-else' } });
    expect(notPicked.ok).toBe(false);
    const inside = await dispatch(h, t.app.logger, 'settings:update', { backup: { autoBackupDir: path.join(t.app.paths.root, 'workspace') } });
    expect(inside.ok).toBe(false);
    expect(!inside.ok && inside.error.message).toMatch(/outside FRIDAY’s data folder/);

    await dispatch(h, t.app.logger, 'app:selectDirectory', { title: 'x' });
    expect((await dispatch(h, t.app.logger, 'settings:update', { backup: { autoBackupDir: picked } })).ok).toBe(true);

    const rel = await dispatch(h, t.app.logger, 'data:relocate', { path: picked, mode: 'copy' });
    expect(rel.ok).toBe(true);
    expect(sh.dataDir).toBe(picked);
    await new Promise((r) => setTimeout(r, 500));
    expect(sh.relaunched).toBe(1);
    expect(existsSync(path.join(picked, 'brain', 'MEMORY.md'))).toBe(true);
  });
});
