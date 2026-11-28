import { promises as fs } from 'node:fs';
import path from 'node:path';
import { walkFiles } from '../projects/fileWalker';

export type Platform = 'android' | 'ios' | 'flutter' | 'react-native' | 'web';

export interface PlatformInfo {
  platform: Platform;
  /** Folders (relative to the scanned root) where this platform's code lives. */
  roots: string[];
  /** The files that identified it. */
  evidence: string[];
  sourceFiles: number;
  testFiles: number;
  languages: Record<string, number>;
  /** A few source files to start reading from. */
  samples: string[];
}

export interface PlatformInventory {
  root: string;
  platforms: PlatformInfo[];
  filesScanned: number;
  truncated: boolean;
}

const SOURCE: Record<Platform, string[]> = {
  android: ['.kt', '.java'],
  ios: ['.swift', '.m', '.mm', '.h'],
  flutter: ['.dart'],
  'react-native': ['.ts', '.tsx', '.js', '.jsx'],
  web: ['.ts', '.tsx', '.js', '.jsx', '.vue', '.svelte'],
};
const TEST_RE = /(^|\/)(test|tests|__tests__|androidTest|spec|[A-Za-z]+Tests)(\/|$)|\.(test|spec)\.[jt]sx?$|_test\.dart$|Tests?\.(swift|kt|java)$/;
const EXCLUDED = ['node_modules', '.git', 'build', 'dist', '.dart_tool', 'Pods', '.gradle', 'DerivedData', '.next', 'coverage', '.expo', 'ios/Pods'];

const read = (f: string) => fs.readFile(f, 'utf8').catch(() => '');

/**
 * Find which mobile/web platforms a codebase contains and where, from manifest files, then count
 * source and test files per platform. Read-only; bounded by maxFiles.
 */
export async function platformInventory(root: string, maxFiles = 20_000): Promise<PlatformInventory> {
  const { entries, truncated } = await walkFiles(root, { excludedNames: EXCLUDED, maxFiles, maxDepth: 12, respectGitignore: true });
  const files = entries.filter((e) => !e.isDirectory).map((e) => e.relPath.split(path.sep).join('/'));
  const found = new Map<Platform, { roots: Set<string>; evidence: Set<string> }>();
  const add = (p: Platform, dir: string, ev: string) => {
    const x = found.get(p) ?? { roots: new Set<string>(), evidence: new Set<string>() };
    x.roots.add(dir || '.');
    x.evidence.add(ev);
    found.set(p, x);
  };

  for (const f of files) {
    const base = path.posix.basename(f);
    const dir = path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f);
    if (base === 'AndroidManifest.xml') add('android', dir.replace(/\/?src\/main$/, ''), f);
    else if ((base === 'build.gradle' || base === 'build.gradle.kts') && /com\.android\.(application|library)|android\s*\{/.test(await read(path.join(root, f)))) add('android', dir, f);
    else if (base.endsWith('.xcodeproj') || f.includes('.xcodeproj/')) add('ios', f.split('.xcodeproj')[0]!.replace(/\/[^/]*$/, ''), f.split('.xcodeproj')[0] + '.xcodeproj');
    else if (base === 'Podfile' || base === 'Package.swift') add('ios', dir, f);
    else if (base === 'pubspec.yaml' && /sdk:\s*flutter/.test(await read(path.join(root, f)))) add('flutter', dir, f);
    else if (base === 'package.json') {
      const pkg = await read(path.join(root, f));
      if (/"react-native"\s*:/.test(pkg)) add('react-native', dir, f);
      else if (/"(react|react-dom|vue|@angular\/core|svelte|next|nuxt|vite|solid-js)"\s*:/.test(pkg)) add('web', dir, f);
    } else if (base === 'index.html' && !dir.includes('/') && !files.some((x) => x.endsWith('package.json'))) add('web', dir, f);
  }
  // Flutter and React Native projects contain android/ and ios/ host folders; keep those as
  // platforms only when they hold real native code (not just the generated host shell).
  const platforms: PlatformInfo[] = [];
  for (const [platform, x] of found) {
    const roots = [...x.roots].sort();
    const inRoots = files.filter((f) => roots.some((r) => r === '.' || f === r || f.startsWith(r + '/')));
    const src = inRoots.filter((f) => SOURCE[platform].includes(path.posix.extname(f)));
    const languages: Record<string, number> = {};
    for (const f of src) languages[path.posix.extname(f).slice(1)] = (languages[path.posix.extname(f).slice(1)] ?? 0) + 1;
    const tests = src.filter((f) => TEST_RE.test(f));
    platforms.push({
      platform,
      roots,
      evidence: [...x.evidence].slice(0, 6),
      sourceFiles: src.length - tests.length,
      testFiles: tests.length,
      languages,
      samples: src.filter((f) => !TEST_RE.test(f)).slice(0, 8),
    });
  }
  const order: Platform[] = ['android', 'ios', 'flutter', 'react-native', 'web'];
  platforms.sort((a, b) => order.indexOf(a.platform) - order.indexOf(b.platform));
  return { root, platforms, filesScanned: files.length, truncated };
}
