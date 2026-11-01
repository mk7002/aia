import { spawn } from 'node:child_process';
import { BoundedBuffer } from '../core/util';

export interface RunOptions {
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  maxOutputChars?: number;
  env?: Record<string, string>;
}

export interface RunResult {
  program: string;
  args: string[];
  cwd: string;
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
  spawnError: string | null;
}

/** Environment variables passed to child processes. Everything else (incl. credentials) is dropped. */
const ENV_ALLOW = /^(PATH|HOME|USER|LOGNAME|LANG|LC_[A-Z]+|TMPDIR|SHELL|TERM|JAVA_HOME|ANDROID_HOME|ANDROID_SDK_ROOT|ANDROID_NDK_HOME|FLUTTER_ROOT|PUB_CACHE|GRADLE_USER_HOME|GEM_HOME|GEM_PATH|RBENV_[A-Z_]+|RBENV_ROOT|NVM_DIR|NVM_BIN|PNPM_HOME|DEVELOPER_DIR|XDG_[A-Z_]+|CI|COCOAPODS_[A-Z_]+|CP_HOME_DIR|SDKROOT|PYENV_ROOT|GOPATH|GOROOT|CARGO_HOME|RUSTUP_HOME)$/;

export function sanitizedEnv(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && ENV_ALLOW.test(k)) out[k] = v;
  }
  return { ...out, NO_COLOR: '1', FORCE_COLOR: '0', CLICOLOR: '0', ...extra };
}

/**
 * Run a program with an argv array — never through a shell — in its own process
 * group so timeouts and cancellation terminate the whole tree.
 */
export function runProcess(program: string, args: string[], opts: RunOptions): Promise<RunResult> {
  const started = Date.now();
  const limit = opts.maxOutputChars ?? 200_000;
  const stdout = new BoundedBuffer(limit);
  const stderr = new BoundedBuffer(limit);

  return new Promise((resolve) => {
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | null = null;

    const finish = (exitCode: number | null, signal: string | null, spawnError: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({
        program,
        args,
        cwd: opts.cwd,
        exitCode,
        signal,
        stdout: stdout.toString(),
        stderr: stderr.toString(),
        durationMs: Date.now() - started,
        timedOut,
        cancelled,
        spawnError,
      });
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(program, args, {
        cwd: opts.cwd,
        env: opts.env ?? sanitizedEnv(),
        shell: false,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({ program, args, cwd: opts.cwd, exitCode: null, signal: null, stdout: '', stderr: '', durationMs: 0, timedOut: false, cancelled: false, spawnError: (err as Error).message });
      return;
    }

    const killTree = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, sig);
      } catch {
        try {
          child.kill(sig);
        } catch {
          /* already exited */
        }
      }
    };
    const terminate = () => {
      killTree('SIGTERM');
      killTimer = setTimeout(() => killTree('SIGKILL'), 3000);
    };
    const onAbort = () => {
      cancelled = true;
      terminate();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, opts.timeoutMs);
    if (opts.signal?.aborted) onAbort();
    else opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.setEncoding('utf8').on('data', (d: string) => stdout.append(d));
    child.stderr?.setEncoding('utf8').on('data', (d: string) => stderr.append(d));
    child.on('error', (err) => finish(null, null, err.message));
    child.on('close', (code, sig) => finish(code, sig, null));
  });
}

export function formatRunResult(r: RunResult): string {
  const cmd = [r.program, ...r.args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
  const status = r.spawnError
    ? `failed to start: ${r.spawnError}`
    : r.timedOut
      ? 'TIMED OUT (process terminated)'
      : r.cancelled
        ? 'CANCELLED'
        : `exit code ${r.exitCode}${r.signal ? ` (signal ${r.signal})` : ''}`;
  const parts = [`$ ${cmd}`, `cwd: ${r.cwd}`, `status: ${status} · ${(r.durationMs / 1000).toFixed(1)}s`];
  if (r.stdout.trim()) parts.push(`--- stdout ---\n${r.stdout.trimEnd()}`);
  if (r.stderr.trim()) parts.push(`--- stderr ---\n${r.stderr.trimEnd()}`);
  if (!r.stdout.trim() && !r.stderr.trim()) parts.push('(no output)');
  return parts.join('\n');
}
