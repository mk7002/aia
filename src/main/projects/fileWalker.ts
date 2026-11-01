import { promises as fs } from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import { throwIfAborted } from '../core/errors';

export interface WalkOptions {
  excludedNames: string[];
  maxFiles: number;
  maxDepth?: number;
  includeHidden?: boolean;
  respectGitignore?: boolean;
  signal?: AbortSignal;
}

export interface WalkEntry {
  relPath: string;
  absPath: string;
  size: number;
  mtimeMs: number;
  isDirectory: boolean;
}

export const BINARY_EXT = new Set(
  'png jpg jpeg gif webp ico icns bmp tiff psd pdf zip gz tgz bz2 xz 7z rar jar aar war apk aab ipa dmg pkg so dylib a o class dex exe dll bin dat db sqlite sqlite3 mp3 mp4 mov avi wav flac ogg ttf otf woff woff2 eot keystore jks p12 mobileprovision car nib storyboardc xcassets lock'.split(' '),
);

/** Language label by extension (for indexing stats and SDK analysis). */
export function languageOf(file: string): string | null {
  const ext = path.extname(file).slice(1).toLowerCase();
  const map: Record<string, string> = {
    ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
    dart: 'Dart', kt: 'Kotlin', kts: 'Kotlin', java: 'Java', swift: 'Swift', m: 'Objective-C', mm: 'Objective-C++', h: 'C/ObjC header',
    py: 'Python', rb: 'Ruby', go: 'Go', rs: 'Rust', c: 'C', cpp: 'C++', cs: 'C#', php: 'PHP',
    json: 'JSON', yaml: 'YAML', yml: 'YAML', xml: 'XML', gradle: 'Gradle', md: 'Markdown', html: 'HTML', css: 'CSS', scss: 'SCSS', sql: 'SQL', sh: 'Shell', plist: 'Plist',
  };
  return map[ext] ?? null;
}

export function isProbablyBinary(file: string): boolean {
  return BINARY_EXT.has(path.extname(file).slice(1).toLowerCase());
}

async function loadGitignore(dir: string): Promise<Ignore | null> {
  try {
    const text = await fs.readFile(path.join(dir, '.gitignore'), 'utf8');
    return ignore().add(text);
  } catch {
    return null;
  }
}

/**
 * Walk a directory tree respecting exclusions and nested .gitignore files.
 * Never follows symlinked directories (prevents escaping the root and cycles).
 */
export async function walkFiles(root: string, opts: WalkOptions): Promise<{ entries: WalkEntry[]; truncated: boolean }> {
  const excluded = new Set(opts.excludedNames);
  const entries: WalkEntry[] = [];
  let truncated = false;
  const maxDepth = opts.maxDepth ?? 30;

  const walk = async (dir: string, depth: number, ignores: Array<{ base: string; ig: Ignore }>): Promise<void> => {
    if (truncated) return;
    throwIfAborted(opts.signal);
    const local = opts.respectGitignore === false ? null : await loadGitignore(dir);
    const scopes = local ? [...ignores, { base: dir, ig: local }] : ignores;
    let dirents: import('node:fs').Dirent[];
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (truncated) return;
      if (excluded.has(d.name)) continue;
      if (!opts.includeHidden && d.name.startsWith('.') && d.name !== '.github') continue;
      if (d.isSymbolicLink()) continue;
      const abs = path.join(dir, d.name);
      const isDir = d.isDirectory();
      const ignored = scopes.some(({ base, ig }) => {
        const rel = path.relative(base, abs).split(path.sep).join('/');
        return rel && ig.ignores(isDir ? `${rel}/` : rel);
      });
      if (ignored) continue;
      const relPath = path.relative(root, abs).split(path.sep).join('/');
      if (isDir) {
        entries.push({ relPath, absPath: abs, size: 0, mtimeMs: 0, isDirectory: true });
        if (depth < maxDepth) await walk(abs, depth + 1, scopes);
      } else if (d.isFile()) {
        if (entries.filter((e) => !e.isDirectory).length >= opts.maxFiles) {
          truncated = true;
          return;
        }
        let size: number;
        let mtimeMs: number;
        try {
          const st = await fs.stat(abs);
          size = st.size;
          mtimeMs = st.mtimeMs;
        } catch {
          continue;
        }
        entries.push({ relPath, absPath: abs, size, mtimeMs, isDirectory: false });
      }
    }
  };
  await walk(root, 0, []);
  return { entries, truncated };
}
