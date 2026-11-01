import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as tar from 'tar';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from './helpers/app';
import { tempDir } from './helpers/env';

const apps: TestApp[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.cleanup();
});

async function app(opts: Parameters<typeof createTestApp>[0] = {}) {
  const a = await createTestApp(opts);
  apps.push(a);
  return a;
}

describe('Workflow K: backup and restore to another installation', () => {
  it('exports knowledge without secrets and restores it into a fresh installation', async () => {
    const source = await app({ apiKey: 'sk-ant-api03-SOURCE-SECRET-KEY-000000000' });
    await source.app.memory.save('Release builds are signed with the CI keystore', 'decision');
    const c = source.app.conversations.create('Signing discussion');
    source.app.conversations.addMessage({ conversationId: c.id, role: 'user', text: 'How are release builds signed?', status: 'complete', taskId: null });
    await source.app.store.appendDaily('Investigated signing');

    const { path: archive, bytes } = await source.app.backups.create('full');
    expect(bytes).toBeGreaterThan(0);

    // No secrets anywhere in the archive.
    const x = tempDir();
    try {
      await tar.x({ file: archive, cwd: x.dir });
      const files: string[] = [];
      await tar.t({ file: archive, onReadEntry: (e) => files.push(e.path) });
      for (const f of files) {
        if (f.endsWith('/') || f.endsWith('.sqlite')) continue;
        expect(readFileSync(path.join(x.dir, f), 'utf8')).not.toContain('SOURCE-SECRET');
      }
      expect(readFileSync(path.join(x.dir, 'database/friday.sqlite')).includes(Buffer.from('SOURCE-SECRET'))).toBe(false);
      expect(files).toContain('brain/MEMORY.md');
      expect(files).toContain('manifest.json');
    } finally {
      x.cleanup();
    }

    const validation = await source.app.backups.validate(archive);
    expect(validation.valid).toBe(true);
    expect(validation.manifest?.scope).toBe('full');

    // Restore into a different installation with no API key.
    const target = await app({ apiKey: null });
    await target.app.memory.save('This memory belongs to the target and will be replaced', 'fact');
    const result = await target.app.restoreBackup(archive);
    expect(result.safetyBackup).toMatch(/friday-full-/);
    expect(target.app.memory.list().map((m) => m.content)).toContain('Release builds are signed with the CI keystore');
    expect(target.app.conversations.list().map((cv) => cv.title)).toContain('Signing discussion');
    expect(target.app.conversations.searchMessages('release signed').length).toBeGreaterThan(0);
    expect((await target.app.providerStatus()).configured).toBe(false); // credentials did not travel
  });

  it('restores a memory-only export without touching conversations', async () => {
    const source = await app();
    await source.app.memory.save('Shopify webhook HMAC uses the app secret', 'fact');
    const { path: archive } = await source.app.backups.create('memory');
    const target = await app();
    const c = target.app.conversations.create('target conversation');
    await target.app.restoreBackup(archive);
    expect(target.app.memory.list().some((m) => m.content.includes('Shopify webhook HMAC'))).toBe(true);
    expect(target.app.conversations.find(c.id)).not.toBeNull();
  });

  it('rejects tampered archives and archives with unsafe paths', async () => {
    const source = await app();
    const { path: archive } = await source.app.backups.create('memory');
    const x = tempDir();
    try {
      await tar.x({ file: archive, cwd: x.dir });
      writeFileSync(path.join(x.dir, 'brain/MEMORY.md'), 'tampered');
      const tampered = path.join(x.dir, 'tampered.tar.gz');
      await tar.c({ gzip: true, file: tampered, cwd: x.dir }, ['manifest.json', 'brain', 'config']);
      const v = await source.app.backups.validate(tampered);
      expect(v.valid).toBe(false);
      expect(v.problems.join('\n')).toMatch(/Checksum mismatch: brain\/MEMORY.md/);

      const evilDir = path.join(x.dir, 'evil');
      mkdirSync(evilDir);
      writeFileSync(path.join(evilDir, 'manifest.json'), JSON.stringify({ format: 'friday-backup', formatVersion: 1, files: [] }));
      const evil = path.join(x.dir, 'evil.tar');
      await tar.c({ file: evil, cwd: evilDir, preservePaths: true }, ['manifest.json']);
      // Append an entry that tries to escape the extraction directory.
      writeFileSync(path.join(x.dir, 'escape.txt'), 'x');
      await tar.r({ file: evil, cwd: evilDir, preservePaths: true }, ['../escape.txt']);
      const ev = await source.app.backups.validate(evil);
      expect(ev.valid).toBe(false);
      await expect(source.app.restoreBackup(evil)).rejects.toThrow(/failed validation/);
    } finally {
      x.cleanup();
    }
  });

  it('refuses to restore a backup from a newer schema version', async () => {
    const source = await app();
    const { path: archive } = await source.app.backups.create('memory');
    const x = tempDir();
    try {
      await tar.x({ file: archive, cwd: x.dir });
      const manifest = JSON.parse(readFileSync(path.join(x.dir, 'manifest.json'), 'utf8'));
      manifest.schemaVersion = 999;
      writeFileSync(path.join(x.dir, 'manifest.json'), JSON.stringify(manifest));
      const future = path.join(x.dir, 'future.tar.gz');
      await tar.c({ gzip: true, file: future, cwd: x.dir }, ['manifest.json', 'brain', 'config']);
      const v = await source.app.backups.validate(future);
      expect(v.problems.join('\n')).toMatch(/newer than this FRIDAY build/);
    } finally {
      x.cleanup();
    }
  });
});
