import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataPaths, type DataPaths } from '../../src/main/core/paths';

export interface TempEnv {
  dir: string;
  paths: DataPaths;
  cleanup: () => void;
}

export function tempDir(prefix = 'friday-test-'): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function tempEnv(): TempEnv {
  const { dir, cleanup } = tempDir();
  return { dir, paths: dataPaths(path.join(dir, 'FRIDAY')), cleanup };
}
