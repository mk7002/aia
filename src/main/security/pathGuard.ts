import { promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FridayError } from '../core/errors';
import { expandHome } from '../core/paths';

export interface PathCheck {
  /** Real (symlink-resolved) absolute path. For non-existent targets, the real parent + remainder. */
  resolved: string;
  root: string;
  exists: boolean;
  sensitive: boolean;
  sensitiveReason?: string;
}

const SENSITIVE_FILE_RE = [
  [/^\.env(\..+)?$/i, 'environment file (may contain secrets)'],
  [/\.(pem|key|p12|pfx|jks|keystore|mobileprovision|cer)$/i, 'key or certificate file'],
  [/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, 'SSH key'],
  [/^\.(npmrc|netrc|pypirc|git-credentials)$/i, 'credential configuration'],
  [/^(credentials|secrets?)(\.[a-z]+)?$/i, 'credentials file'],
  [/^service[-_]?account.*\.json$/i, 'service account credentials'],
  [/^local\.properties$/i, 'local properties (may contain signing secrets)'],
] as const;

/** Files that may hold secrets (.env, keys, credentials): never indexed or summarised. */
export const isSensitiveName = (fileName: string): boolean => SENSITIVE_FILE_RE.some(([re]) => re.test(fileName));

/** Directories FRIDAY must never touch, even if a parent directory is authorized. */
const FORBIDDEN_DIRS = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', 'Library/Keychains', 'Library/Cookies', '.config/gh', '.config/anthropic'].map((d) =>
  path.join(os.homedir(), d),
);

function realOrSelf(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Enforces filesystem boundaries for agent tools:
 *  - paths must resolve (following symlinks) inside an authorized root,
 *  - FRIDAY's own data directory is off-limits except its workspace,
 *  - well-known credential stores are always forbidden,
 *  - sensitive files are flagged so the permission engine can require approval.
 */
export class PathGuard {
  private roots: string[] = [];
  private internalRoot: string | null = null;
  private internalAllowed: string[] = [];

  setRoots(roots: string[]): void {
    const real = roots.filter(Boolean).map((r) => realOrSelf(path.resolve(expandHome(r))));
    this.roots = Array.from(new Set(real));
  }

  getRoots(): string[] {
    return [...this.roots];
  }

  /** The FRIDAY data dir is protected; only the listed subdirectories (workspace) are tool-accessible. */
  setInternal(dataDir: string, allowedSubdirs: string[]): void {
    this.internalRoot = realOrSelf(dataDir);
    this.internalAllowed = allowedSubdirs.map((d) => realOrSelf(d));
  }

  /** Resolve a possibly-relative path against `base` and validate it. */
  async check(input: string, base?: string): Promise<PathCheck> {
    if (typeof input !== 'string' || !input.trim() || input.includes('\0')) throw new FridayError('validation', 'Invalid path');
    const expanded = expandHome(input.trim());
    const abs = path.resolve(base ?? this.roots[0] ?? process.cwd(), expanded);

    // Resolve symlinks on the longest existing prefix; append the non-existent remainder.
    let existing = abs;
    const remainder: string[] = [];
    let exists = true;
    for (;;) {
      try {
        await fs.lstat(existing);
        break;
      } catch {
        exists = false;
        const parent = path.dirname(existing);
        if (parent === existing) break;
        remainder.unshift(path.basename(existing));
        existing = parent;
      }
    }
    let real: string;
    try {
      real = await fs.realpath(existing);
    } catch {
      throw new FridayError('permission', `Cannot resolve path: ${input}`);
    }
    const resolved = remainder.length ? path.join(real, ...remainder) : real;

    for (const f of FORBIDDEN_DIRS) {
      if (isInside(resolved, realOrSelf(f))) throw new FridayError('permission', `Access to ${f.replace(os.homedir(), '~')} is never allowed.`);
    }
    if (this.internalRoot && isInside(resolved, this.internalRoot) && !this.internalAllowed.some((a) => isInside(resolved, a))) {
      throw new FridayError('permission', "FRIDAY's own configuration, memory and database cannot be modified through file tools.", {
        suggestedAction: 'Use the Memory and Settings screens, or the memory tools.',
      });
    }
    const root = this.roots.find((r) => isInside(resolved, r));
    if (!root) {
      throw new FridayError('permission', `Path is outside the authorized directories: ${input}`, {
        suggestedAction: 'Add the directory in Settings → Workspace, or add it as a project.',
      });
    }
    const name = path.basename(resolved);
    const hit = SENSITIVE_FILE_RE.find(([re]) => re.test(name));
    return { resolved, root, exists: exists && remainder.length === 0, sensitive: !!hit, sensitiveReason: hit?.[1] };
  }

  /** Synchronous containment check for already-resolved paths. */
  isAuthorized(resolvedPath: string): boolean {
    const real = realOrSelf(resolvedPath);
    return this.roots.some((r) => isInside(real, r));
  }
}

export { isInside };
