import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClaudeCodeStatus } from '@shared/types';
import { runProcess, sanitizedEnv } from '../../tools/processRunner';
import { which } from '../../projects/toolchains';

/**
 * Environment for the Claude Code child process. Built from FRIDAY's allow-list, so
 * ANTHROPIC_API_KEY and other credentials are never passed: Claude Code then uses the
 * subscription login stored in the macOS Keychain.
 */
export function claudeCodeEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env = sanitizedEnv(extra);
  if (process.env.CLAUDE_CONFIG_DIR) env.CLAUDE_CONFIG_DIR = process.env.CLAUDE_CONFIG_DIR;
  return env;
}

const CANDIDATES = [
  path.join(os.homedir(), '.claude', 'local', 'claude'),
  path.join(os.homedir(), '.local', 'bin', 'claude'),
  '/opt/homebrew/bin/claude',
  '/usr/local/bin/claude',
];

/** Locate the `claude` executable: PATH (login-shell PATH is adopted at startup), then common install locations. */
export async function findClaudeBinary(override?: string): Promise<string | null> {
  if (override) return override;
  const onPath = await which('claude');
  if (onPath) return onPath;
  for (const c of CANDIDATES) {
    try {
      await fs.access(c, fs.constants.X_OK);
      return c;
    } catch {
      /* not here */
    }
  }
  return null;
}

/** Inspect the installed Claude Code CLI: version and subscription login. Makes no model requests. */
export async function claudeCodeStatus(override?: string): Promise<ClaudeCodeStatus> {
  const bin = await findClaudeBinary(override);
  if (!bin) {
    return {
      found: false,
      path: null,
      version: null,
      loggedIn: false,
      authMethod: null,
      email: null,
      message: 'Claude Code is not installed. Install it (see claude.com/claude-code), then run `claude` once and sign in with your Claude account.',
    };
  }
  const cwd = os.homedir();
  const versionRun = await runProcess(bin, ['--version'], { cwd, timeoutMs: 15_000, env: claudeCodeEnv() });
  const version = versionRun.exitCode === 0 ? (versionRun.stdout.trim().split(/\s+/)[0] ?? null) : null;
  const auth = await runProcess(bin, ['auth', 'status'], { cwd, timeoutMs: 15_000, env: claudeCodeEnv() });
  let info: Record<string, unknown> = {};
  try {
    info = JSON.parse(auth.stdout) as Record<string, unknown>;
  } catch {
    /* older versions may print text */
  }
  const authMethod = typeof info.authMethod === 'string' ? info.authMethod : null;
  const account = (info.account ?? {}) as Record<string, unknown>;
  const email = typeof info.email === 'string' ? info.email : typeof account.email === 'string' ? account.email : null;
  const loggedIn = auth.exitCode === 0 && authMethod !== 'none';
  const usesApiKey = authMethod !== null && /api.?key|console/i.test(authMethod);
  return {
    found: true,
    path: bin,
    version,
    loggedIn,
    authMethod,
    email,
    message: !loggedIn
      ? 'Claude Code is installed but not signed in. Open Terminal, run `claude`, and sign in with your Claude account (/login).'
      : usesApiKey
        ? `Signed in with ${authMethod}. Usage will be billed to that API account, not your subscription.`
        : `Signed in${email ? ` as ${email}` : ''}${authMethod ? ` (${authMethod})` : ''}.`,
  };
}
