import { promises as fs } from 'node:fs';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { FridayError } from '../core/errors';
import { nowIso } from '../core/util';
import { MIGRATIONS, type Migration } from './migrations';

export type Db = BetterSqlite3.Database;

export interface OpenResult {
  db: Db;
  schemaVersion: number;
  recovered: boolean;
  warnings: string[];
}

function applyPragmas(db: Db): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
}

export function currentSchemaVersion(db: Db): number {
  const exists = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
    .get();
  if (!exists) return 0;
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null };
  return row.v ?? 0;
}

/** Apply pending migrations, each in its own transaction. */
export function migrate(db: Db, migrations: Migration[] = MIGRATIONS): number {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  const current = currentSchemaVersion(db);
  const latestKnown = migrations.length ? migrations[migrations.length - 1]!.version : 0;
  if (current > latestKnown) {
    throw new FridayError(
      'storage',
      `Database schema version ${current} is newer than this FRIDAY build supports (${latestKnown}).`,
      { suggestedAction: 'Update FRIDAY, or restore a backup made with this version.' },
    );
  }
  for (const m of migrations) {
    if (m.version <= current) continue;
    const run = db.transaction(() => {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.version, m.name, nowIso());
    });
    run();
  }
  return currentSchemaVersion(db);
}

/**
 * Open the database, running integrity checks and migrations.
 * A corrupt database is moved aside (never deleted) and a fresh one created;
 * markdown memory is the source of truth, so the memory index can be rebuilt.
 */
export async function openDatabase(file: string): Promise<OpenResult> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const warnings: string[] = [];
  const tryOpen = (): Db => {
    const db = new BetterSqlite3(file);
    try {
      applyPragmas(db);
      const check = db.pragma('quick_check', { simple: true });
      if (check !== 'ok') throw new Error(`quick_check reported: ${String(check)}`);
      return db;
    } catch (err) {
      db.close();
      throw err;
    }
  };

  let db: Db;
  let recovered = false;
  try {
    db = tryOpen();
  } catch (err) {
    const aside = `${file}.corrupt-${Date.now()}`;
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        await fs.rename(file + suffix, aside + suffix);
      } catch {
        /* file may not exist */
      }
    }
    warnings.push(
      `The database could not be opened (${(err as Error).message}). It was moved to ${aside} and a new database was created. Memory files are intact and have been re-indexed.`,
    );
    recovered = true;
    db = tryOpen();
  }
  const schemaVersion = migrate(db);
  return { db, schemaVersion, recovered, warnings };
}

export function openMemoryDatabase(): Db {
  const db = new BetterSqlite3(':memory:');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

/** Consistent online backup using SQLite's backup API. */
export async function backupDatabase(db: Db, destination: string): Promise<void> {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await db.backup(destination);
}

/** Build a safe FTS5 MATCH expression from free text: quoted terms OR-ed together. */
export function ftsQuery(text: string, maxTerms = 12): string | null {
  const terms = Array.from(
    new Set(
      text
        .toLowerCase()
        .split(/[^\p{L}\p{N}_]+/u)
        .filter((t) => t.length >= 2 && !STOPWORDS.has(t)),
    ),
  ).slice(0, maxTerms);
  if (!terms.length) return null;
  return terms.map((t) => `"${t.replace(/"/g, '""')}"`).join(' OR ');
}

export const STOPWORDS = new Set(
  `a an and are as at be but by can could did do does for from had has have how i if in into is it its me my of on or our please should so that the their them then there these this to was we were what when where which who why will with would you your friday hey hi hello tell show give make let get`.split(
    /\s+/,
  ),
);
