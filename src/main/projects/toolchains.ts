import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolchainInfo } from '@shared/types';
import { runProcess, sanitizedEnv } from '../tools/processRunner';

interface Probe {
  name: string;
  command: string;
  args: string[];
  parse?: (out: string) => string | null;
  hint: string;
}

const firstLine = (s: string) => s.split('\n').map((l) => l.trim()).find(Boolean) ?? null;

const PROBES: Probe[] = [
  { name: 'Node.js', command: 'node', args: ['--version'], hint: 'Install Node.js from nodejs.org or with nvm.' },
  { name: 'npm', command: 'npm', args: ['--version'], hint: 'npm ships with Node.js.' },
  { name: 'pnpm', command: 'pnpm', args: ['--version'], hint: 'Install with `corepack enable` or `npm i -g pnpm`.' },
  { name: 'Git', command: 'git', args: ['--version'], hint: 'Install the Xcode Command Line Tools: `xcode-select --install`.' },
  { name: 'Flutter', command: 'flutter', args: ['--version'], parse: (o) => /Flutter\s+([\d.]+[^\s]*)/.exec(o)?.[1] ?? firstLine(o), hint: 'Install the Flutter SDK (docs.flutter.dev) and add flutter/bin to PATH.' },
  { name: 'Dart', command: 'dart', args: ['--version'], parse: (o) => /Dart SDK version:\s*([^\s]+)/.exec(o)?.[1] ?? firstLine(o), hint: 'Dart ships with Flutter.' },
  { name: 'Java', command: 'java', args: ['-version'], parse: (o) => /version "([^"]+)"/.exec(o)?.[1] ?? firstLine(o), hint: 'Install a JDK (e.g. Android Studio’s bundled JBR) and set JAVA_HOME.' },
  { name: 'Gradle', command: 'gradle', args: ['--version'], parse: (o) => /Gradle\s+([\d.]+)/.exec(o)?.[1] ?? null, hint: 'Projects normally use ./gradlew; a global Gradle is optional.' },
  { name: 'Android Debug Bridge', command: 'adb', args: ['--version'], parse: (o) => /version\s+([\d.]+)/.exec(o)?.[1] ?? firstLine(o), hint: 'Install Android SDK platform-tools and add them to PATH.' },
  { name: 'Xcode', command: 'xcodebuild', args: ['-version'], parse: (o) => firstLine(o), hint: 'Install Xcode from the App Store and run `sudo xcode-select -s /Applications/Xcode.app`.' },
  { name: 'Swift', command: 'swift', args: ['--version'], parse: (o) => /Swift version ([\d.]+)/.exec(o)?.[1] ?? firstLine(o), hint: 'Swift ships with Xcode.' },
  { name: 'CocoaPods', command: 'pod', args: ['--version'], hint: 'Install with `brew install cocoapods` or `gem install cocoapods`.' },
  { name: 'TypeScript (global)', command: 'tsc', args: ['--version'], hint: 'Usually installed per project; a global tsc is optional.' },
  { name: 'Python 3', command: 'python3', args: ['--version'], hint: 'Install from python.org or Homebrew.' },
];

/** Locate an executable on PATH without spawning a shell. */
export async function which(command: string, envPath = process.env.PATH ?? ''): Promise<string | null> {
  for (const dir of envPath.split(':').filter(Boolean)) {
    const candidate = path.join(dir, command);
    try {
      await fs.access(candidate, fs.constants.X_OK);
      const st = await fs.stat(candidate);
      if (st.isFile()) return candidate;
    } catch {
      /* not here */
    }
  }
  return null;
}

export class ToolchainService {
  private cache: { at: number; data: ToolchainInfo[] } | null = null;

  async detect(force = false): Promise<ToolchainInfo[]> {
    if (!force && this.cache && Date.now() - this.cache.at < 5 * 60_000) return this.cache.data;
    const data = await Promise.all(
      PROBES.map(async (p): Promise<ToolchainInfo> => {
        const bin = await which(p.command);
        if (!bin) return { name: p.name, command: p.command, available: false, version: null, hint: p.hint };
        const r = await runProcess(bin, p.args, { cwd: process.env.HOME ?? '/', timeoutMs: 30_000, env: sanitizedEnv() });
        const out = `${r.stdout}\n${r.stderr}`;
        const ok = r.exitCode === 0;
        return { name: p.name, command: p.command, available: ok, version: ok ? (p.parse ? p.parse(out) : firstLine(out)) : null, hint: ok ? null : `${p.command} is on PATH but failed to run (${firstLine(r.stderr) ?? `exit ${r.exitCode}`}). ${p.hint}` };
      }),
    );
    this.cache = { at: Date.now(), data };
    return data;
  }
}

/**
 * Apps launched from Finder inherit a minimal PATH. Resolve the user's login-shell PATH
 * once at startup so toolchains installed via Homebrew/nvm/Flutter are found.
 */
export async function resolveLoginShellPath(): Promise<string | null> {
  const shell = process.env.SHELL || '/bin/zsh';
  const marker = '__FRIDAY_PATH__';
  const r = await runProcess(shell, ['-ilc', `printf '${marker}%s${marker}' "$PATH"`], { cwd: process.env.HOME ?? '/', timeoutMs: 8000, env: { HOME: process.env.HOME ?? '', USER: process.env.USER ?? '', SHELL: shell, TERM: 'dumb' } });
  const m = new RegExp(`${marker}(.*?)${marker}`).exec(r.stdout);
  return m?.[1] || null;
}
