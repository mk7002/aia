import { promises as fs, writeFileSync } from 'node:fs';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { backupDatabase, currentSchemaVersion, ftsQuery, migrate, openDatabase, openMemoryDatabase } from '../src/main/db/database';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, type Migration } from '../src/main/db/migrations';
import { ConversationRepo, TaskRepo } from '../src/main/db/repos';
import { tempDir } from './helpers/env';

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe('database initialization and migrations', () => {
  it('creates the schema and records the migration version', async () => {
    const t = tempDir();
    cleanup = t.cleanup;
    const { db, schemaVersion, recovered } = await openDatabase(path.join(t.dir, 'friday.sqlite'));
    expect(recovered).toBe(false);
    expect(schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table')").all() as Array<{ name: string }>).map((r) => r.name);
    for (const t of ['conversations', 'messages', 'projects', 'tasks', 'task_steps', 'tool_executions', 'approvals', 'memories', 'memory_sources', 'knowledge_chunks', 'skills', 'activity_logs', 'schema_migrations']) {
      expect(tables).toContain(t);
    }
    db.close();
  });

  it('is idempotent when migrating twice and applies new migrations in order', () => {
    const db = openMemoryDatabase();
    expect(migrate(db)).toBe(LATEST_SCHEMA_VERSION);
    const extra: Migration = { version: LATEST_SCHEMA_VERSION + 1, name: 'test_add_column', sql: 'ALTER TABLE kv ADD COLUMN note TEXT;' };
    expect(migrate(db, [...MIGRATIONS, extra])).toBe(LATEST_SCHEMA_VERSION + 1);
    const cols = (db.prepare('PRAGMA table_info(kv)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(cols).toContain('note');
  });

  it('rolls back a failing migration and leaves the version unchanged', () => {
    const db = openMemoryDatabase();
    const bad: Migration = { version: LATEST_SCHEMA_VERSION + 1, name: 'bad', sql: 'CREATE TABLE ok_table (x INT); THIS IS NOT SQL;' };
    expect(() => migrate(db, [...MIGRATIONS, bad])).toThrow();
    expect(currentSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='ok_table'").get()).toBeUndefined();
  });

  it('refuses to open a database from a newer FRIDAY version', () => {
    const db = openMemoryDatabase();
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, ?, ?)').run('future', new Date().toISOString());
    expect(() => migrate(db)).toThrow(/newer than this FRIDAY build/);
  });

  it('moves a corrupt database aside and recovers with a fresh one', async () => {
    const t = tempDir();
    cleanup = t.cleanup;
    const file = path.join(t.dir, 'friday.sqlite');
    writeFileSync(file, 'this is definitely not a sqlite database'.repeat(200));
    const res = await openDatabase(file);
    expect(res.recovered).toBe(true);
    expect(res.warnings[0]).toMatch(/could not be opened/);
    const files = await fs.readdir(t.dir);
    expect(files.some((f) => f.startsWith('friday.sqlite.corrupt-'))).toBe(true);
    expect(res.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    res.db.close();
  });
});

describe('conversation persistence', () => {
  it('persists conversations and messages across reopen, with FTS search', async () => {
    const t = tempDir();
    cleanup = t.cleanup;
    const file = path.join(t.dir, 'friday.sqlite');
    let { db } = await openDatabase(file);
    const repo = new ConversationRepo(db);
    const c = repo.create('Gradle debugging');
    repo.addMessage({ conversationId: c.id, role: 'user', text: 'Why does the Gradle build fail with duplicate class kotlin stdlib?', status: 'complete', taskId: null });
    repo.addMessage({ conversationId: c.id, role: 'assistant', text: 'Exclude the old kotlin-stdlib-jdk7 artifact.', status: 'complete', taskId: null });
    db.close();

    ({ db } = await openDatabase(file));
    const repo2 = new ConversationRepo(db);
    expect(repo2.list()).toHaveLength(1);
    const msgs = repo2.messages(c.id);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    const hits = repo2.searchMessages('duplicate class gradle');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0]!.refId).toBe(c.id);
    repo2.delete(c.id);
    expect(repo2.messages(c.id)).toHaveLength(0);
    expect(repo2.searchMessages('gradle')).toHaveLength(0);
    db.close();
  });

  it('returns only the latest N messages in chronological order', () => {
    const db = openMemoryDatabase();
    const repo = new ConversationRepo(db);
    const c = repo.create('x');
    for (let i = 0; i < 10; i++) repo.addMessage({ conversationId: c.id, role: i % 2 ? 'assistant' : 'user', text: `m${i}`, status: 'complete', taskId: null, createdAt: new Date(1_700_000_000_000 + i * 1000).toISOString() });
    expect(repo.messages(c.id, 3).map((m) => m.text)).toEqual(['m7', 'm8', 'm9']);
  });
});

describe('task persistence and transactions', () => {
  it('stores plans atomically and computes progress', () => {
    const db = openMemoryDatabase();
    const tasks = new TaskRepo(db);
    const task = tasks.create({ title: 'Build', description: 'd', conversationId: null, projectId: null });
    tasks.setPlan(task.id, [
      { title: 'a', status: 'done' },
      { title: 'b', status: 'in_progress' },
      { title: 'c', status: 'pending' },
      { title: 'd', status: 'skipped' },
    ]);
    const t = tasks.get(task.id);
    expect(t.plan.map((s) => s.title)).toEqual(['a', 'b', 'c', 'd']);
    expect(t.progress).toBeCloseTo(0.5);
  });

  it('marks running tasks and pending approvals as interrupted/expired on restart', () => {
    const db = openMemoryDatabase();
    const tasks = new TaskRepo(db);
    const task = tasks.create({ title: 'Long', description: '', conversationId: null, projectId: null });
    const ap = tasks.createApproval({ taskId: task.id, conversationId: null, tool: 'run_command', summary: 's', reason: 'r', risk: 'high', input: {} });
    expect(tasks.markInterrupted()).toBe(1);
    expect(tasks.get(task.id).status).toBe('interrupted');
    expect(tasks.getApproval(ap.id).status).toBe('expired');
    expect(() => tasks.resolveApproval(ap.id, 'approved')).toThrow(/already expired/);
  });

  it('rolls back a transaction on failure', () => {
    const db = openMemoryDatabase();
    const tasks = new TaskRepo(db);
    const task = tasks.create({ title: 'T', description: '', conversationId: null, projectId: null });
    tasks.setPlan(task.id, [{ title: 'keep', status: 'pending' }]);
    // Invalid status violates the CHECK constraint midway; the whole replacement must roll back.
    expect(() => tasks.setPlan(task.id, [{ title: 'new', status: 'pending' }, { title: 'bad', status: 'nope' as never }])).toThrow();
    expect(tasks.plan(task.id).map((s) => s.title)).toEqual(['keep']);
  });
});

describe('backup', () => {
  it('produces a consistent copy using the SQLite backup API', async () => {
    const t = tempDir();
    cleanup = t.cleanup;
    const { db } = await openDatabase(path.join(t.dir, 'a.sqlite'));
    new ConversationRepo(db).create('persist me');
    const dest = path.join(t.dir, 'copy.sqlite');
    await backupDatabase(db, dest);
    const copy = new BetterSqlite3(dest, { readonly: true });
    expect((copy.prepare('SELECT title FROM conversations').get() as { title: string }).title).toBe('persist me');
    copy.close();
    db.close();
  });
});

describe('ftsQuery', () => {
  it('quotes terms, drops stopwords and cannot inject FTS syntax', () => {
    expect(ftsQuery('What is the "gradle" NEAR(build) fix?')).toBe('"gradle" OR "near" OR "build" OR "fix"');
    expect(ftsQuery('the a of')).toBeNull();
  });
});
