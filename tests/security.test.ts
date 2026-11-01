import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PathGuard } from '../src/main/security/pathGuard';
import { assessCommand } from '../src/main/security/commandPolicy';
import { decide } from '../src/main/security/permissions';
import { DEFAULT_SETTINGS } from '../src/main/core/settings';
import { runProcess, sanitizedEnv } from '../src/main/tools/processRunner';
import { tempDir } from './helpers/env';

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

function setup() {
  const t = tempDir();
  cleanup = t.cleanup;
  const root = path.join(t.dir, 'workspace');
  const outside = path.join(t.dir, 'outside');
  const data = path.join(t.dir, 'FRIDAY');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  mkdirSync(path.join(data, 'workspace'), { recursive: true });
  mkdirSync(path.join(data, 'config'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;');
  writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
  const guard = new PathGuard();
  guard.setRoots([root, path.join(data, 'workspace')]);
  guard.setInternal(data, [path.join(data, 'workspace')]);
  return { guard, root, outside, data };
}

describe('PathGuard', () => {
  it('allows files inside authorized roots, including not-yet-existing ones', async () => {
    const { guard, root } = setup();
    const ok = await guard.check('src/a.ts', root);
    expect(ok.exists).toBe(true);
    const created = await guard.check('src/new/dir/file.ts', root);
    expect(created.exists).toBe(false);
    expect(created.resolved.endsWith(path.join('src', 'new', 'dir', 'file.ts'))).toBe(true);
  });

  it('rejects paths outside the authorized roots', async () => {
    const { guard, root, outside } = setup();
    await expect(guard.check(path.join(outside, 'secret.txt'), root)).rejects.toThrow(/outside the authorized/);
    await expect(guard.check('/etc/passwd', root)).rejects.toThrow(/outside the authorized/);
  });

  it('rejects relative path traversal', async () => {
    const { guard, root } = setup();
    await expect(guard.check('../outside/secret.txt', root)).rejects.toThrow(/outside/);
    await expect(guard.check('src/../../outside/secret.txt', root)).rejects.toThrow(/outside/);
  });

  it('rejects symbolic links that point outside the root (file and directory)', async () => {
    const { guard, root, outside } = setup();
    symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
    symlinkSync(outside, path.join(root, 'linkdir'));
    await expect(guard.check('link.txt', root)).rejects.toThrow(/outside/);
    await expect(guard.check('linkdir/secret.txt', root)).rejects.toThrow(/outside/);
    // Even creating a new file through a symlinked directory is rejected.
    await expect(guard.check('linkdir/new.txt', root)).rejects.toThrow(/outside/);
  });

  it("protects FRIDAY's own data directory except the workspace", async () => {
    const { guard, data } = setup();
    guard.setRoots([data]);
    await expect(guard.check(path.join(data, 'config', 'settings.json'))).rejects.toThrow(/own configuration/);
    await expect(guard.check(path.join(data, 'workspace', 'proj', 'x.ts'))).resolves.toBeTruthy();
  });

  it('never allows credential stores even when home is authorized', async () => {
    const guard = new PathGuard();
    guard.setRoots([os.homedir()]);
    await expect(guard.check('~/.ssh/id_rsa')).rejects.toThrow(/never allowed/);
    await expect(guard.check('~/.aws/credentials')).rejects.toThrow(/never allowed/);
  });

  it('flags sensitive files', async () => {
    const { guard, root } = setup();
    writeFileSync(path.join(root, '.env'), 'API_KEY=x');
    const c = await guard.check('.env', root);
    expect(c.sensitive).toBe(true);
  });
});

describe('command policy', () => {
  const roots = ['/Users/me/work'];
  const risk = (p: string, ...a: string[]) => assessCommand(p, a, roots).risk;
  const cat = (p: string, ...a: string[]) => assessCommand(p, a, roots).category;

  it('allows non-destructive development commands', () => {
    expect(risk('npm', 'test')).toBe('execute');
    expect(risk('flutter', 'analyze')).toBe('execute');
    expect(risk('flutter', 'test')).toBe('execute');
    expect(risk('./gradlew', 'assembleDebug')).toBe('execute');
    expect(risk('git', 'status')).toBe('execute');
    expect(risk('git', '-C', '/Users/me/work/x', 'log', '--oneline')).toBe('execute');
    expect(risk('xcodebuild', '-list')).toBe('execute');
  });

  it('routes dependency installation to its own permission', () => {
    expect(cat('npm', 'install')).toBe('deps');
    expect(cat('pnpm', 'add', 'zod')).toBe('deps');
    expect(cat('flutter', 'pub', 'get')).toBe('deps');
    expect(cat('pod', 'install')).toBe('deps');
    expect(risk('npx', 'create-react-app', 'x')).toBe('high');
  });

  it('classifies destructive, publishing and network operations', () => {
    expect(risk('rm', '-rf', 'build')).toBe('destructive');
    expect(risk('git', 'reset', '--hard')).toBe('destructive');
    expect(risk('git', 'clean', '-fd')).toBe('destructive');
    expect(risk('git', 'branch', '-D', 'feature')).toBe('destructive');
    expect(risk('git', 'push', 'origin', 'main')).toBe('external');
    expect(risk('npm', 'publish')).toBe('external');
    expect(risk('curl', 'https://example.com')).toBe('external');
    expect(risk('find', '.', '-delete')).toBe('destructive');
    expect(risk('chmod', '-R', '777', '.')).toBe('destructive');
  });

  it('prohibits privilege escalation and system configuration', () => {
    expect(risk('sudo', 'rm', '-rf', '/')).toBe('prohibited');
    expect(risk('security', 'find-generic-password')).toBe('prohibited');
    expect(risk('csrutil', 'disable')).toBe('prohibited');
    expect(risk('/usr/bin/sudo', 'ls')).toBe('prohibited');
    expect(risk('ls; rm -rf ~')).toBe('prohibited');
  });

  it('treats shells, inline code and unknown programs as high risk', () => {
    expect(risk('bash', '-c', 'echo hi')).toBe('high');
    expect(risk('node', '-e', 'process.exit(1)')).toBe('high');
    expect(risk('python3', 'script.py')).toBe('high');
    expect(risk('some-random-tool', '--do-things')).toBe('high');
  });

  it('raises risk when arguments reference paths outside authorized roots', () => {
    expect(risk('cat', '/etc/passwd')).toBe('high');
    expect(risk('cat', '/Users/me/work/readme.md')).toBe('execute');
  });
});

describe('permission engine', () => {
  const p = DEFAULT_SETTINGS.permissions;
  it('enforces mandatory boundaries regardless of autonomy', () => {
    const auto = { ...p, autonomy: 'autonomous' as const, fileWrite: 'allow' as const, terminal: 'allow' as const, gitWrite: 'allow' as const };
    expect(decide({ category: 'terminal', risk: 'prohibited' }, auto).action).toBe('deny');
    expect(decide({ category: 'terminal', risk: 'destructive' }, auto).action).toBe('ask');
    expect(decide({ category: 'git.write', risk: 'external' }, auto).action).toBe('ask');
    expect(decide({ category: 'memory.core', risk: 'write' }, auto).action).toBe('ask');
    expect(decide({ category: 'fs.write', risk: 'write', overwritesExisting: true }, auto).action).toBe('ask');
    expect(decide({ category: 'fs.read', risk: 'read', sensitive: true }, auto).action).toBe('ask');
  });

  it('applies the hybrid default policy', () => {
    expect(decide({ category: 'fs.read', risk: 'read' }, p).action).toBe('allow');
    expect(decide({ category: 'fs.write', risk: 'write' }, p).action).toBe('allow');
    expect(decide({ category: 'terminal', risk: 'execute' }, p).action).toBe('allow');
    expect(decide({ category: 'deps', risk: 'high' }, p).action).toBe('ask');
    expect(decide({ category: 'terminal', risk: 'high' }, p).action).toBe('ask');
    expect(decide({ category: 'network', risk: 'high' }, p).action).toBe('ask');
  });

  it('respects cautious mode, explicit deny and explicit opt-in', () => {
    expect(decide({ category: 'fs.write', risk: 'write' }, { ...p, autonomy: 'cautious' }).action).toBe('ask');
    expect(decide({ category: 'terminal', risk: 'execute' }, { ...p, terminal: 'deny' }).action).toBe('deny');
    expect(decide({ category: 'deps', risk: 'high' }, { ...p, dependencyInstall: 'allow' }).action).toBe('allow');
    expect(decide({ category: 'deps', risk: 'high' }, { ...p, dependencyInstall: 'allow', autonomy: 'cautious' }).action).toBe('ask');
  });
});

describe('process runner', () => {
  it('captures stdout, stderr and exit codes without a shell', async () => {
    const r = await runProcess(process.execPath, ['-e', 'console.log("out"); console.error("err"); process.exit(3)'], { cwd: os.tmpdir(), timeoutMs: 10_000, env: { ...sanitizedEnv(), ELECTRON_RUN_AS_NODE: '1' } });
    expect(r.exitCode).toBe(3);
    expect(r.stdout.trim()).toBe('out');
    expect(r.stderr.trim()).toBe('err');
  });

  it('does not interpret shell metacharacters', async () => {
    const r = await runProcess('/bin/echo', ['hello; rm -rf /tmp/should-not-run', '$(whoami)'], { cwd: os.tmpdir(), timeoutMs: 5000 });
    expect(r.stdout.trim()).toBe('hello; rm -rf /tmp/should-not-run $(whoami)');
  });

  it('kills processes that exceed the timeout', async () => {
    const r = await runProcess('/bin/sleep', ['30'], { cwd: os.tmpdir(), timeoutMs: 300 });
    expect(r.timedOut).toBe(true);
    expect(r.durationMs).toBeLessThan(5000);
  });

  it('cancels a running process via AbortSignal', async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const r = await runProcess('/bin/sleep', ['30'], { cwd: os.tmpdir(), timeoutMs: 30_000, signal: ac.signal });
    expect(r.cancelled).toBe(true);
    expect(r.durationMs).toBeLessThan(5000);
  });

  it('does not pass credentials from the environment to child processes', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-not-leak-123456';
    process.env.GITHUB_TOKEN = ['gh', 'p_shouldnotleak'].join('');
    try {
      const r = await runProcess('/usr/bin/env', [], { cwd: os.tmpdir(), timeoutMs: 5000 });
      expect(r.stdout).not.toContain('sk-ant-should-not-leak');
      expect(r.stdout).not.toContain(['gh', 'p_shouldnotleak'].join(''));
      expect(r.stdout).toContain('PATH=');
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.GITHUB_TOKEN;
    }
  });

  it('reports a missing program instead of throwing', async () => {
    const r = await runProcess('/nonexistent/tool', [], { cwd: os.tmpdir(), timeoutMs: 5000 });
    expect(r.spawnError).toBeTruthy();
    expect(r.exitCode).toBeNull();
  });
});
