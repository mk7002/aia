import { createReadStream, promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import * as tar from 'tar';
import type { BackupManifest, BackupValidation } from '@shared/types';
import { backupDatabase, currentSchemaVersion, type Db } from '../db/database';
import { LATEST_SCHEMA_VERSION } from '../db/migrations';
import { FridayError } from '../core/errors';
import type { DataPaths } from '../core/paths';
import { redact } from '../core/redact';
import { nowIso } from '../core/util';

const CONFIG_FILES = ['settings.json', 'providers.json', 'permissions.json'];
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;

async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    createReadStream(file).on('data', (d) => hash.update(d)).on('end', () => resolve()).on('error', reject);
  });
  return hash.digest('hex');
}

async function listFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listFiles(p, base)));
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

export interface BackupDeps {
  paths: DataPaths;
  appVersion: string;
  db: () => Db;
}

/**
 * Portable backups of FRIDAY's knowledge. Archives contain the markdown brain, non-secret
 * configuration and (for full backups) a consistent SQLite snapshot, plus a manifest with
 * SHA-256 checksums. API keys are stored outside the data directory (macOS Keychain-backed
 * safeStorage) and are therefore never included.
 */
export class BackupService {
  constructor(private readonly d: BackupDeps) {}

  /** Create an archive. `outDir`/`prefix` let automatic backups write straight into the user's backup folder. */
  async create(scope: 'full' | 'memory', opts: { outDir?: string; prefix?: string } = {}): Promise<{ path: string; bytes: number }> {
    const staging = await fs.mkdtemp(path.join(os.tmpdir(), 'friday-backup-'));
    try {
      await fs.cp(this.d.paths.brain, path.join(staging, 'brain'), { recursive: true, filter: (src) => !path.basename(src).startsWith('.') || src === this.d.paths.brain });
      try {
        await fs.copyFile(path.join(this.d.paths.root, 'chip.json'), path.join(staging, 'chip.json'));
      } catch {
        /* pre-chip data folder */
      }
      await fs.mkdir(path.join(staging, 'config'), { recursive: true });
      for (const f of CONFIG_FILES) {
        try {
          const text = await fs.readFile(path.join(this.d.paths.config, f), 'utf8');
          if (redact(text) !== text) throw new FridayError('validation', `${f} appears to contain a secret; refusing to include it in a backup.`);
          await fs.writeFile(path.join(staging, 'config', f), text);
        } catch (err) {
          if (err instanceof FridayError) throw err;
        }
      }
      let schemaVersion = currentSchemaVersion(this.d.db());
      if (scope === 'full') {
        await backupDatabase(this.d.db(), path.join(staging, 'database', 'friday.sqlite'));
        const copy = new BetterSqlite3(path.join(staging, 'database', 'friday.sqlite'));
        schemaVersion = currentSchemaVersion(copy);
        copy.close();
      }
      const files = await listFiles(staging);
      const manifest: BackupManifest = {
        format: 'friday-backup',
        formatVersion: 1,
        appVersion: this.d.appVersion,
        createdAt: nowIso(),
        scope,
        schemaVersion,
        files: await Promise.all(files.map(async (f) => ({ path: f, size: (await fs.stat(path.join(staging, f))).size, sha256: await sha256File(path.join(staging, f)) }))),
      };
      await fs.writeFile(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2));
      const outDir = opts.outDir ?? this.d.paths.backups;
      await fs.mkdir(outDir, { recursive: true });
      const out = path.join(outDir, `${opts.prefix ?? `friday-${scope}`}-${manifest.createdAt.replace(/[:.]/g, '-')}.tar.gz`);
      // Write under a temporary name and rename, so a synced folder never sees a half-written archive.
      const partial = `${out}.partial`;
      await tar.c({ gzip: true, file: partial, cwd: staging, portable: true }, ['manifest.json', ...files]);
      await fs.rename(partial, out);
      return { path: out, bytes: (await fs.stat(out)).size };
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }

  /** Extract into a temp dir with path-safety filters and verify the manifest. Caller removes `dir`. */
  async extractAndValidate(archive: string): Promise<BackupValidation & { dir: string | null }> {
    const problems: string[] = [];
    let stat;
    try {
      stat = await fs.stat(archive);
    } catch {
      return { valid: false, manifest: null, problems: ['Archive not found'], dir: null };
    }
    if (stat.size > MAX_ARCHIVE_BYTES) return { valid: false, manifest: null, problems: ['Archive is too large'], dir: null };
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'friday-restore-'));
    try {
      await tar.x({
        file: archive,
        cwd: dir,
        strict: true,
        filter: (p, entry) => {
          const type = (entry as { type?: string }).type;
          const ok = !path.isAbsolute(p) && !p.split(/[\\/]/).includes('..') && (type === 'File' || type === 'Directory' || type === undefined);
          if (!ok) problems.push(`Rejected unsafe archive entry: ${p}`);
          return ok;
        },
      });
    } catch (err) {
      problems.push(`Archive could not be extracted: ${(err as Error).message}`);
      return { valid: false, manifest: null, problems, dir };
    }
    let manifest: BackupManifest;
    try {
      manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8')) as BackupManifest;
    } catch {
      problems.push('manifest.json is missing or invalid');
      return { valid: false, manifest: null, problems, dir };
    }
    if (manifest.format !== 'friday-backup' || manifest.formatVersion !== 1) problems.push('Not a FRIDAY backup (unknown format)');
    if (manifest.schemaVersion > LATEST_SCHEMA_VERSION) problems.push(`Backup schema version ${manifest.schemaVersion} is newer than this FRIDAY build supports (${LATEST_SCHEMA_VERSION})`);
    const actual = new Set((await listFiles(dir)).filter((f) => f !== 'manifest.json'));
    for (const f of manifest.files ?? []) {
      if (!actual.has(f.path)) {
        problems.push(`Missing file: ${f.path}`);
        continue;
      }
      actual.delete(f.path);
      const sum = await sha256File(path.join(dir, f.path));
      if (sum !== f.sha256) problems.push(`Checksum mismatch: ${f.path}`);
    }
    for (const extra of actual) problems.push(`Unexpected file not listed in manifest: ${extra}`);
    if (!(manifest.files ?? []).some((f) => f.path === 'brain/MEMORY.md')) problems.push('Backup does not contain brain/MEMORY.md');
    for (const f of CONFIG_FILES) {
      try {
        const text = await fs.readFile(path.join(dir, 'config', f), 'utf8');
        if (redact(text) !== text) problems.push(`config/${f} contains what looks like a secret`);
      } catch {
        /* optional */
      }
    }
    const dbFile = path.join(dir, 'database', 'friday.sqlite');
    try {
      await fs.access(dbFile);
      const db = new BetterSqlite3(dbFile, { readonly: true });
      try {
        const check = db.pragma('integrity_check', { simple: true });
        if (check !== 'ok') problems.push(`Database integrity check failed: ${String(check)}`);
      } finally {
        db.close();
      }
    } catch (err) {
      if (manifest.scope === 'full') problems.push(`Database snapshot unusable: ${(err as Error).message}`);
    }
    return { valid: problems.length === 0, manifest, problems, dir };
  }

  async validate(archive: string): Promise<BackupValidation> {
    const res = await this.extractAndValidate(archive);
    if (res.dir) await fs.rm(res.dir, { recursive: true, force: true });
    return { valid: res.valid, manifest: res.manifest, problems: res.problems };
  }

  /**
   * Replace the brain/config (and database for full backups) with an archive's content.
   * The caller must close the database before and reopen it after (see App.restoreBackup).
   */
  async applyExtracted(dir: string, manifest: BackupManifest): Promise<void> {
    const p = this.d.paths;
    const stamp = Date.now();
    const asideBrain = `${p.brain}.pre-restore-${stamp}`;
    await fs.rename(p.brain, asideBrain);
    try {
      await fs.cp(path.join(dir, 'brain'), p.brain, { recursive: true });
    } catch (err) {
      await fs.rm(p.brain, { recursive: true, force: true });
      await fs.rename(asideBrain, p.brain);
      throw err;
    }
    await fs.rm(asideBrain, { recursive: true, force: true });
    for (const f of CONFIG_FILES) {
      try {
        await fs.copyFile(path.join(dir, 'config', f), path.join(p.config, f));
      } catch {
        /* not in archive */
      }
    }
    try {
      await fs.copyFile(path.join(dir, 'chip.json'), path.join(p.root, 'chip.json'));
    } catch {
      /* archive from before chips: keep the current identity */
    }
    if (manifest.scope === 'full') {
      for (const suffix of ['-wal', '-shm']) await fs.rm(p.databaseFile + suffix, { force: true });
      await fs.copyFile(path.join(dir, 'database', 'friday.sqlite'), p.databaseFile);
    }
  }
}
