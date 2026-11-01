import os from 'node:os';
import path from 'node:path';

/** Resolved locations inside the FRIDAY data directory. */
export interface DataPaths {
  root: string;
  config: string;
  settingsFile: string;
  providersFile: string;
  permissionsFile: string;
  brain: string;
  daily: string;
  brainProjects: string;
  skills: string;
  knowledge: string;
  brainBackups: string;
  database: string;
  databaseFile: string;
  workspace: string;
  logs: string;
  exports: string;
  backups: string;
}

export const DEFAULT_DATA_DIR = path.join(os.homedir(), 'FRIDAY');

export function expandHome(p: string): string {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function dataPaths(root: string): DataPaths {
  const r = path.resolve(expandHome(root));
  const brain = path.join(r, 'brain');
  return {
    root: r,
    config: path.join(r, 'config'),
    settingsFile: path.join(r, 'config', 'settings.json'),
    providersFile: path.join(r, 'config', 'providers.json'),
    permissionsFile: path.join(r, 'config', 'permissions.json'),
    brain,
    daily: path.join(brain, 'daily'),
    brainProjects: path.join(brain, 'projects'),
    skills: path.join(brain, 'skills'),
    knowledge: path.join(brain, 'knowledge'),
    brainBackups: path.join(brain, 'backups'),
    database: path.join(r, 'database'),
    databaseFile: path.join(r, 'database', 'friday.sqlite'),
    workspace: path.join(r, 'workspace'),
    logs: path.join(r, 'logs'),
    exports: path.join(r, 'exports'),
    backups: path.join(r, 'exports', 'backups'),
  };
}
