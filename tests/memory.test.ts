import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BrainStore } from '../src/main/brain/brainStore';
import { MemoryService } from '../src/main/brain/memoryService';
import { insertEntry, parseMemoryFile, similarity } from '../src/main/brain/memoryFile';
import { MEMORY_MD } from '../src/main/brain/templates';
import { Logger } from '../src/main/core/logger';
import { openDatabase, type Db } from '../src/main/db/database';
import { ActivityRepo } from '../src/main/db/repos';
import { tempEnv, type TempEnv } from './helpers/env';

let env: TempEnv;
let db: Db;

async function boot(): Promise<MemoryService> {
  const store = new BrainStore(env.paths);
  await store.initialize();
  ({ db } = await openDatabase(env.paths.databaseFile));
  const logger = new Logger(null);
  logger.attach(new ActivityRepo(db));
  const mem = new MemoryService(db, store, logger);
  await mem.sync();
  return mem;
}

afterEach(() => {
  try {
    db?.close();
  } catch {
    /* already closed */
  }
  env?.cleanup();
});

describe('memory file format', () => {
  it('parses sections and markers and ignores fenced code', () => {
    const md = `# M\n\n## Preferences\n- Use pnpm <!-- mem:ABC -->\n- No marker yet\n\n\`\`\`\n- not a bullet\n\`\`\`\n## Facts\n* Another\n`;
    const parsed = parseMemoryFile(md);
    expect(parsed.entries.map((e) => [e.id, e.text, e.section])).toEqual([
      ['ABC', 'Use pnpm', 'Preferences'],
      [null, 'No marker yet', 'Preferences'],
      [null, 'Another', 'Facts'],
    ]);
  });

  it('inserts into the right section and keeps the rest of the file intact', () => {
    const out = insertEntry(MEMORY_MD, 'Commands', 'Run `flutter test --coverage`', 'ID1');
    const parsed = parseMemoryFile(out);
    expect(parsed.entries).toEqual([expect.objectContaining({ id: 'ID1', section: 'Commands' })]);
    expect(out).toContain('## Facts');
    expect(out.indexOf('ID1')).toBeLessThan(out.indexOf('## Facts'));
  });

  it('scores similar statements as similar', () => {
    expect(similarity('Prefers pnpm for Node projects', 'Prefers npm for Node projects')).toBeGreaterThan(0.45);
    expect(similarity('Prefers pnpm for Node projects', 'Kotlin coroutines for Android networking')).toBeLessThan(0.1);
  });
});

describe('MemoryService', () => {
  it('saves a memory to MEMORY.md and retrieves it by relevance', async () => {
    env = tempEnv();
    const mem = await boot();
    const res = await mem.save('Use pnpm instead of npm for all Node.js projects', 'preference');
    await mem.save('The Shopify app uses API version 2024-10', 'fact');
    expect(res.entry.status).toBe('active');
    const file = await fs.readFile(path.join(env.paths.brain, 'MEMORY.md'), 'utf8');
    expect(file).toContain(`Use pnpm instead of npm for all Node.js projects <!-- mem:${res.entry.id} -->`);

    const ctx = mem.retrieve('Which Shopify API version should I use?', { limit: 5, tokenBudget: 2000 });
    expect(ctx.preferences.map((p) => p.content)).toContain('Use pnpm instead of npm for all Node.js projects');
    expect(ctx.hits[0]?.snippet).toMatch(/Shopify app uses API version/);
  });

  it('persists across restarts (re-open database and brain)', async () => {
    env = tempEnv();
    let mem = await boot();
    const saved = await mem.save('Android SDK minSdk is 24', 'fact');
    db.close();
    mem = await boot();
    expect(mem.get(saved.entry.id).content).toBe('Android SDK minSdk is 24');
    expect(mem.search('minSdk android').map((h) => h.refId)).toContain(saved.entry.id);
  });

  it('edits and deletes entries in both the file and the index', async () => {
    env = tempEnv();
    const mem = await boot();
    const { entry } = await mem.save('Default branch is main', 'convention');
    await mem.update(entry.id, 'Default branch is develop');
    let file = await fs.readFile(path.join(env.paths.brain, 'MEMORY.md'), 'utf8');
    expect(file).toContain('Default branch is develop');
    expect(file).not.toContain('Default branch is main');
    await mem.delete(entry.id);
    file = await fs.readFile(path.join(env.paths.brain, 'MEMORY.md'), 'utf8');
    expect(file).not.toContain(entry.id);
    expect(() => mem.get(entry.id)).toThrow(/not found/);
  });

  it('picks up edits made directly in MEMORY.md on sync', async () => {
    env = tempEnv();
    const mem = await boot();
    const { entry } = await mem.save('iOS deployment target is 13.0', 'fact');
    const file = path.join(env.paths.brain, 'MEMORY.md');
    let text = await fs.readFile(file, 'utf8');
    text = text.replace('13.0', '15.0').replace('## Context', '## Context\n\n- Added by hand in an editor');
    await fs.writeFile(file, text);
    await mem.sync();
    expect(mem.get(entry.id).content).toBe('iOS deployment target is 15.0');
    const handAdded = mem.list().find((e) => e.content === 'Added by hand in an editor');
    expect(handAdded).toBeDefined();
    // The marker was assigned and written back to the file.
    expect(await fs.readFile(file, 'utf8')).toContain(`<!-- mem:${handAdded!.id} -->`);
  });

  it('flags conflicts and supersedes the older memory on explicit correction', async () => {
    env = tempEnv();
    const mem = await boot();
    const old = await mem.save('Prefers npm for Node projects', 'preference');
    const flagged = await mem.save('Prefers pnpm for Node projects', 'preference');
    expect(flagged.conflicts.map((c) => c.existing.id)).toContain(old.entry.id);
    expect(flagged.superseded).toEqual([]);

    const corrected = await mem.save('Prefers bun for Node projects', 'preference', { replaces: flagged.entry.id });
    expect(corrected.superseded).toEqual([flagged.entry.id]);
    const superseded = mem.get(flagged.entry.id);
    expect(superseded.status).toBe('superseded');
    expect(superseded.supersededBy).toBe(corrected.entry.id);
    const file = await fs.readFile(path.join(env.paths.brain, 'MEMORY.md'), 'utf8');
    expect(file).not.toContain('Prefers pnpm');
    expect(file).toContain('Prefers bun');
    // Superseded memories are excluded from retrieval.
    const ctx = mem.retrieve('node package manager', { limit: 10, tokenBudget: 5000 });
    expect(ctx.preferences.map((p) => p.id)).not.toContain(flagged.entry.id);
  });

  it('keeps proposed memories out of the file until approved', async () => {
    env = tempEnv();
    const mem = await boot();
    const res = await mem.save('Always run ./gradlew lint before commits', 'convention', { pending: true });
    expect(res.entry.status).toBe('pending_approval');
    let file = await fs.readFile(path.join(env.paths.brain, 'MEMORY.md'), 'utf8');
    expect(file).not.toContain('gradlew lint');
    await mem.approvePending(res.entry.id);
    file = await fs.readFile(path.join(env.paths.brain, 'MEMORY.md'), 'utf8');
    expect(file).toContain('gradlew lint');
    expect(mem.get(res.entry.id).status).toBe('active');
  });

  it('refuses to store secrets', async () => {
    env = tempEnv();
    const mem = await boot();
    await expect(mem.save('My key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'fact')).rejects.toThrow(/secret/);
  });

  it('serializes concurrent saves without losing entries', async () => {
    env = tempEnv();
    const mem = await boot();
    await Promise.all(Array.from({ length: 10 }, (_, i) => mem.save(`Concurrent fact number ${i} about module${i}`, 'fact')));
    const parsed = parseMemoryFile(await fs.readFile(path.join(env.paths.brain, 'MEMORY.md'), 'utf8'));
    expect(parsed.entries).toHaveLength(10);
  });

  it('indexes daily notes and knowledge files for search', async () => {
    env = tempEnv();
    const mem = await boot();
    await mem.store.appendDaily('Fixed CocoaPods cache corruption by running pod deintegrate');
    await fs.writeFile(path.join(env.paths.knowledge, 'firebase.md'), '# Firebase\n\n## Firestore rules\nUse request.auth.uid checks for writes.\n');
    await mem.sync();
    const hits = mem.search('firestore rules auth');
    expect(hits[0]?.path).toBe('knowledge/firebase.md');
    expect(mem.search('cocoapods deintegrate')[0]?.sourceType).toBe('daily');
  });
});

describe('BrainStore safety', () => {
  it('never overwrites existing brain files on initialization', async () => {
    env = tempEnv();
    const store = new BrainStore(env.paths);
    await store.initialize();
    await fs.writeFile(path.join(env.paths.brain, 'USER.md'), 'custom user notes');
    const report = await store.initialize();
    expect(report.created).toEqual([]);
    expect(await fs.readFile(path.join(env.paths.brain, 'USER.md'), 'utf8')).toBe('custom user notes');
  });

  it('recovers a corrupted (binary) core memory file while preserving the original', async () => {
    env = tempEnv();
    const store = new BrainStore(env.paths);
    await store.initialize();
    await fs.writeFile(path.join(env.paths.brain, 'MEMORY.md'), Buffer.from([0, 1, 2, 0, 255]));
    const report = await store.initialize();
    expect(report.warnings[0]).toMatch(/MEMORY.md could not be read/);
    const names = await fs.readdir(env.paths.brain);
    expect(names.some((n) => n.startsWith('MEMORY.md.unreadable-'))).toBe(true);
    expect(await fs.readFile(path.join(env.paths.brain, 'MEMORY.md'), 'utf8')).toContain('# MEMORY');
  });

  it('rejects paths that escape the brain directory and keeps backups on write', async () => {
    env = tempEnv();
    const store = new BrainStore(env.paths);
    await store.initialize();
    expect(() => store.resolve('../config/settings.json')).toThrow(/outside/);
    expect(() => store.resolve('/etc/passwd')).toThrow();
    expect(() => store.resolve('backups/x.md')).toThrow(/read-only/);
    await store.write('USER.md', 'v2');
    await store.write('USER.md', 'v3');
    const backups = await fs.readdir(env.paths.brainBackups);
    expect(backups.filter((b) => b.startsWith('USER.md.'))).toHaveLength(2);
  });
});
