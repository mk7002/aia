import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Effort } from '@shared/types';
import { CancelledError, FridayError } from '../../core/errors';
import { BoundedBuffer } from '../../core/util';
import { claudeCodeEnv } from './cli';
import { BRIDGE_SERVER_NAME } from './toolBridge';

export interface ClaudeCodeRunOptions {
  binary: string;
  /** Empty working directory owned by FRIDAY, so no project hooks/.mcp.json/CLAUDE.md are picked up. */
  cwd: string;
  systemPrompt: string;
  prompt: string;
  mcpConfig: string;
  model?: string;
  effort?: Effort;
  maxTurns: number;
  webResearch: boolean;
  /** Upper bound for a single MCP tool call (approvals can take a while). */
  toolTimeoutMs: number;
  /**
   * Let Claude Code load the user's claude.ai connectors (no --strict-mcp-config) and route every
   * tool call it isn't pre-allowed to make through this FRIDAY bridge tool, which decides it.
   */
  permissionTool?: string;
  signal: AbortSignal;
}

export interface ClaudeCodeHandlers {
  onText?: (delta: string) => void;
  onThinking?: () => void;
  onToolStart?: (name: string) => void;
  onRetry?: (info: { attempt: number; maxRetries: number; error: string }) => void;
  onInit?: (info: { model: string | null; mcpStatus: string | null }) => void;
  /** Subscription usage windows (`rate_limit_event`). */
  onRateLimit?: (info: Record<string, unknown>) => void;
}

export interface ClaudeCodeResult {
  texts: string[];
  resultText: string;
  subtype: string;
  isError: boolean;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  model: string | null;
  permissionDenials: number;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

/** Build the argument list. Claude Code's built-in tools are disabled; only FRIDAY's MCP tools are available. */
export function claudeCodeArgs(o: Pick<ClaudeCodeRunOptions, 'mcpConfig' | 'model' | 'effort' | 'maxTurns' | 'webResearch' | 'permissionTool'> & { systemPromptFile: string }): string[] {
  const builtins = o.webResearch ? 'WebSearch,WebFetch' : '';
  const allowed = [`mcp__${BRIDGE_SERVER_NAME}__*`, ...(o.webResearch ? ['WebSearch', 'WebFetch'] : [])];
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--system-prompt-file', o.systemPromptFile,
    '--tools', builtins,
    '--mcp-config', o.mcpConfig,
    // Without connectors only FRIDAY's bridge is loaded. With them, the other servers load too, but
    // none of their tools is pre-allowed: each call asks FRIDAY's permission tool first.
    ...(o.permissionTool ? [] : ['--strict-mcp-config']),
    '--allowedTools', allowed.join(','),
    ...(o.permissionTool ? ['--permission-prompts', 'host', '--permission-prompt-tool', o.permissionTool] : ['--permission-prompts', 'none']),
    '--setting-sources', 'user',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--max-turns', String(o.maxTurns),
  ];
  if (o.model) args.push('--model', o.model);
  if (o.effort) args.push('--effort', o.effort);
  return args;
}

/** Translate Claude Code failure text into actionable FRIDAY errors. */
export function mapClaudeCodeError(text: string, lastRetryError: string | null): FridayError {
  const t = `${text} ${lastRetryError ?? ''}`;
  if (/not logged in|please run \/login|invalid api key|authentication_failed|oauth|unauthori[sz]ed|login required/i.test(t)) {
    return new FridayError('credentials', 'Claude Code is not signed in (or the login expired).', {
      details: text,
      suggestedAction: 'Open Terminal, run `claude`, and sign in with your Claude account. Then use Settings → AI → Test connection.',
    });
  }
  if (/usage limit|rate.?limit|limit reached|too many requests|overloaded/i.test(t)) {
    return new FridayError('rate_limit', 'Your Claude plan’s usage limit was reached, or the service is busy.', {
      retryable: true,
      details: text,
      suggestedAction: 'Wait for the limit to reset (Claude subscriptions use rolling usage windows), then retry.',
    });
  }
  if (/unknown option|unrecognized|invalid option|error: option/i.test(t)) {
    return new FridayError('config', 'This Claude Code version does not support the options FRIDAY needs.', {
      details: text,
      suggestedAction: 'Update Claude Code: run `claude update` in Terminal (v2.1.259 or later is required).',
    });
  }
  if (/model.*(not found|not available|invalid)|model_not_found/i.test(t)) {
    return new FridayError('config', 'The selected Claude Code model is not available to your account.', { details: text, suggestedAction: 'Choose “Account default” in Settings → AI.' });
  }
  if (/requires usage credits|usage credits|insufficient.*credit/i.test(t)) {
    const model = /^([\w.\- ]+?) requires usage credits/i.exec(t.trim())?.[1]?.trim();
    return new FridayError('config', `${model ? `The “${model}” model` : 'The selected Claude Code model'} is out of usage credits on your Claude account.`, {
      details: text,
      suggestedAction: 'In Settings → AI, pick a model that has credit (e.g. Opus or Sonnet, or “Account default”) — or add credits at claude.ai → Settings → Usage.',
    });
  }
  if (/billing|credit balance/i.test(t)) {
    return new FridayError('provider', 'Claude Code reported a billing problem with the signed-in account.', { details: text, suggestedAction: 'Check the signed-in account at claude.ai → Settings → Billing, or switch the model in Settings → AI.' });
  }
  return new FridayError('provider', 'Claude Code failed to complete the request.', { details: text || lastRetryError || undefined, retryable: true });
}

/**
 * Run one agent turn through the Claude Code CLI with streaming JSON output.
 * Cancellation sends SIGINT, then SIGTERM, then SIGKILL to the process group.
 */
export async function runClaudeCode(o: ClaudeCodeRunOptions, h: ClaudeCodeHandlers = {}): Promise<ClaudeCodeResult> {
  if (o.signal.aborted) throw new CancelledError();
  await fs.mkdir(o.cwd, { recursive: true });
  const promptDir = await fs.mkdtemp(path.join(o.cwd, 'run-'));
  const systemPromptFile = path.join(promptDir, 'system-prompt.md');
  await fs.writeFile(systemPromptFile, o.systemPrompt, { mode: 0o600 });

  const env = claudeCodeEnv({
    MCP_TIMEOUT: '30000',
    MCP_TOOL_TIMEOUT: String(o.toolTimeoutMs),
    CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT: String(o.toolTimeoutMs),
    CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  });
  const args = claudeCodeArgs({ ...o, systemPromptFile });

  try {
    return await new Promise<ClaudeCodeResult>((resolve, reject) => {
      const child = spawn(o.binary, args, { cwd: o.cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const stderr = new BoundedBuffer(20_000);
      const texts: string[] = [];
      let result: Json | null = null;
      let model: string | null = null;
      let lastRetryError: string | null = null;
      let buf = '';
      let settled = false;
      const timers: NodeJS.Timeout[] = [];

      const kill = (sig: NodeJS.Signals) => {
        if (child.pid === undefined || child.exitCode !== null) return;
        try {
          process.kill(-child.pid, sig);
        } catch {
          child.kill(sig);
        }
      };
      const onAbort = () => {
        kill('SIGINT');
        timers.push(setTimeout(() => kill('SIGTERM'), 3000), setTimeout(() => kill('SIGKILL'), 6000));
      };
      o.signal.addEventListener('abort', onAbort, { once: true });
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        o.signal.removeEventListener('abort', onAbort);
        timers.forEach(clearTimeout);
        fn();
      };

      const handleLine = (line: string) => {
        let msg: Json;
        try {
          msg = JSON.parse(line) as Json;
        } catch {
          return; // not JSON (e.g. a warning line)
        }
        const type = msg.type;
        if (type === 'system' && msg.subtype === 'init') {
          model = typeof msg.model === 'string' ? msg.model : null;
          const servers = Array.isArray(msg.mcp_servers) ? (msg.mcp_servers as Json[]) : [];
          const friday = servers.find((s) => s.name === BRIDGE_SERVER_NAME);
          h.onInit?.({ model, mcpStatus: friday ? String(friday.status) : null });
        } else if (type === 'rate_limit_event' && msg.rate_limit_info && typeof msg.rate_limit_info === 'object') {
          h.onRateLimit?.(msg.rate_limit_info as Record<string, unknown>);
        } else if (type === 'system' && msg.subtype === 'api_retry') {
          lastRetryError = String(msg.error ?? 'unknown');
          h.onRetry?.({ attempt: Number(msg.attempt ?? 0), maxRetries: Number(msg.max_retries ?? 0), error: lastRetryError });
        } else if (type === 'stream_event' && msg.parent_tool_use_id == null) {
          const ev = obj(msg.event);
          if (ev.type === 'content_block_delta') {
            const d = obj(ev.delta);
            if (d.type === 'text_delta' && typeof d.text === 'string') h.onText?.(d.text);
          } else if (ev.type === 'content_block_start') {
            const b = obj(ev.content_block);
            if (b.type === 'thinking' || b.type === 'redacted_thinking') h.onThinking?.();
            else if (b.type === 'tool_use' || b.type === 'server_tool_use') h.onToolStart?.(String(b.name ?? ''));
          }
        } else if (type === 'assistant' && msg.parent_tool_use_id == null) {
          const content = obj(msg.message).content;
          const text = Array.isArray(content) ? (content as Json[]).filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('') : '';
          if (text.trim()) texts.push(text);
        } else if (type === 'result') {
          result = msg;
        }
      };

      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        buf += chunk;
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) handleLine(line);
        }
      });
      child.stderr.setEncoding('utf8').on('data', (d: string) => stderr.append(d));
      child.on('error', (err) =>
        done(() => reject(new FridayError('config', `Could not start Claude Code: ${err.message}`, { suggestedAction: 'Check that Claude Code is installed (Settings → AI).' }))),
      );
      child.on('close', (code) => {
        if (buf.trim()) handleLine(buf.trim());
        done(() => {
          if (o.signal.aborted) return reject(new CancelledError());
          const r = result as Json | null;
          if (!r) {
            return reject(mapClaudeCodeError(stderr.toString().trim() || `Claude Code exited with code ${code} without a result.`, lastRetryError));
          }
          const usage = obj(r.usage);
          const resultText = typeof r.result === 'string' ? r.result : '';
          const subtype = String(r.subtype ?? '');
          const isError = r.is_error === true || (subtype !== 'success' && subtype !== '');
          if (isError && subtype !== 'error_max_turns') {
            return reject(mapClaudeCodeError(resultText || stderr.toString().trim() || subtype, lastRetryError));
          }
          resolve({
            texts,
            resultText,
            subtype,
            isError,
            usage: {
              inputTokens: Number(usage.input_tokens ?? 0),
              outputTokens: Number(usage.output_tokens ?? 0),
              cacheReadTokens: Number(usage.cache_read_input_tokens ?? 0),
              cacheWriteTokens: Number(usage.cache_creation_input_tokens ?? 0),
            },
            model,
            permissionDenials: Array.isArray(r.permission_denials) ? r.permission_denials.length : 0,
          });
        });
      });

      child.stdin.on('error', () => undefined);
      child.stdin.end(o.prompt);
    });
  } finally {
    await fs.rm(promptDir, { recursive: true, force: true });
  }
}
