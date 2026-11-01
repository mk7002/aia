import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { DataFolderInfo } from '@shared/types';
import { FridayError } from '../core/errors';
import { expandHome } from '../core/paths';
import { isInside } from '../security/pathGuard';

const CLOUD_MARKERS = ['/Library/Mobile Documents/', '/Library/CloudStorage/', '/Dropbox/', '/Google Drive/', '/OneDrive/', '/iCloud Drive/'];

/** Live SQLite databases can be corrupted by file-sync services; detect common sync roots. */
export function isCloudSynced(p: string): boolean {
  const normalized = path.resolve(p) + '/';
  return CLOUD_MARKERS.some((m) => normalized.includes(m));
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(
    () => true,
    () => false,
  );
}

export async function looksLikeFridayData(dir: string): Promise<boolean> {
  return (await exists(path.join(dir, 'brain', 'MEMORY.md'))) && (await exists(path.join(dir, 'database')));
}

async function isEmptyDir(dir: string): Promise<boolean> {
  try {
    return (await fs.readdir(dir)).filter((n) => n !== '.DS_Store').length === 0;
  } catch {
    return true;
  }
}

/**
 * Decide how a user-chosen folder would be used as FRIDAY's data directory:
 *  - it already holds FRIDAY data → use it as-is (e.g. an external disk from another Mac);
 *  - it is empty → it becomes the data directory;
 *  - otherwise → a FRIDAY subfolder inside it.
 */
export async function inspectDataFolder(chosenRaw: string, currentDataDir: string): Promise<DataFolderInfo> {
  const chosen = await fs.realpath(path.resolve(expandHome(chosenRaw))).catch(() => path.resolve(expandHome(chosenRaw)));
  const current = await fs.realpath(path.resolve(currentDataDir)).catch(() => path.resolve(currentDataDir));
  let proposedDataDir = chosen;
  let hasFridayData = await looksLikeFridayData(chosen);
  if (!hasFridayData && !(await isEmptyDir(chosen))) {
    proposedDataDir = path.join(chosen, 'FRIDAY');
    hasFridayData = await looksLikeFridayData(proposedDataDir);
    if (!hasFridayData && !(await isEmptyDir(proposedDataDir))) {
      return { chosen, proposedDataDir, hasFridayData: false, cloudSynced: isCloudSynced(chosen), problem: `${proposedDataDir} already exists and is not a FRIDAY data folder.` };
    }
  }
  let problem: string | null = null;
  if (proposedDataDir === current) problem = 'This is already FRIDAY’s data folder.';
  else if (isInside(proposedDataDir, current)) problem = 'The new folder cannot be inside the current data folder.';
  else if (isInside(current, proposedDataDir)) problem = 'The new folder cannot contain the current data folder.';
  else if (proposedDataDir === os.homedir() || proposedDataDir === '/') problem = 'Choose a dedicated folder, not your home or root folder.';
  return { chosen, proposedDataDir, hasFridayData, cloudSynced: isCloudSynced(proposedDataDir), problem };
}

/**
 * Copy the whole data directory to a new location and verify the copied database.
 * The source is left untouched. The caller must have checkpointed and closed the database.
 */
export async function copyDataDir(from: string, to: string): Promise<{ files: number }> {
  if (await looksLikeFridayData(to)) throw new FridayError('conflict', `${to} already contains FRIDAY data; it will not be overwritten.`);
  if (!(await isEmptyDir(to))) throw new FridayError('conflict', `${to} is not empty.`);
  await fs.mkdir(to, { recursive: true });
  let files = 0;
  await fs.cp(from, to, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => {
      const base = path.basename(src);
      if (base.endsWith('.tmp') || base === '.DS_Store') return false;
      files++;
      return true;
    },
  });
  const dbFile = path.join(to, 'database', 'friday.sqlite');
  if (await exists(dbFile)) {
    const db = new BetterSqlite3(dbFile, { readonly: true });
    try {
      const check = db.pragma('integrity_check', { simple: true });
      if (check !== 'ok') throw new FridayError('storage', `The copied database failed its integrity check (${String(check)}). The original folder is unchanged.`);
    } finally {
      db.close();
    }
  }
  if (!(await looksLikeFridayData(to))) throw new FridayError('storage', 'The copy is incomplete (brain/MEMORY.md missing). The original folder is unchanged.');
  return { files };
}
