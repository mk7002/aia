import os from 'node:os';
import { z } from 'zod';
import type { ClaudeCodeStatus } from '@shared/types';
import { FridayError } from '../../core/errors';
import { runProcess } from '../../tools/processRunner';
import type { AIProvider, GenerateResult, ModelInfo, ProviderCapabilities, ValidationResult } from '../types';
import { claudeCodeEnv, claudeCodeStatus, findClaudeBinary } from './cli';
import { mapClaudeCodeError } from './runner';

/** Model aliases understood by Claude Code; '' lets the CLI use the account default. */
export const CLAUDE_CODE_MODELS: ModelInfo[] = [
  { id: '', displayName: 'Account default' },
  { id: 'sonnet', displayName: 'Sonnet (latest)' },
  { id: 'opus', displayName: 'Opus (latest)' },
  { id: 'haiku', displayName: 'Haiku (latest)' },
];

/**
 * Provider backed by the local Claude Code CLI and the user's Claude subscription.
 * Claude Code runs its own agent loop, so the agent engine drives it through
 * `runClaudeCode` + the MCP tool bridge instead of `streamResponse`.
 */
export class ClaudeCodeProvider implements AIProvider {
  readonly id = 'claude-code';
  private statusCache: { at: number; value: ClaudeCodeStatus } | null = null;

  constructor(private readonly opts: { binaryOverride?: string; model: () => string }) {}

  binary(): Promise<string | null> {
    return findClaudeBinary(this.opts.binaryOverride);
  }

  async status(force = false): Promise<ClaudeCodeStatus> {
    if (!force && this.statusCache && Date.now() - this.statusCache.at < 60_000) return this.statusCache.value;
    const value = await claudeCodeStatus(this.opts.binaryOverride);
    this.statusCache = { at: Date.now(), value };
    return value;
  }

  getProviderCapabilities(): ProviderCapabilities {
    return { streaming: true, tools: true, structuredOutput: false, effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], webResearch: true, maxOutputTokens: 128_000 };
  }

  /** Checks installation and login, then sends one tiny prompt (uses a small amount of plan usage). */
  async validateConfiguration(): Promise<ValidationResult> {
    const st = await this.status(true);
    if (!st.found || !st.loggedIn || !st.path) return { ok: false, message: st.message };
    const model = this.opts.model();
    const args = ['-p', 'Reply with exactly the word OK.', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--setting-sources', 'user', '--disable-slash-commands', '--no-session-persistence', '--max-turns', '1'];
    if (model) args.push('--model', model);
    const r = await runProcess(st.path, args, { cwd: os.tmpdir(), timeoutMs: 120_000, env: claudeCodeEnv() });
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(r.stdout) as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
    if (r.exitCode === 0 && parsed && parsed.is_error !== true) {
      return { ok: true, message: `Connected through Claude Code ${st.version ?? ''} — ${st.message}`.replace(/\s+/g, ' ').trim(), model: model || 'account default' };
    }
    const fe = mapClaudeCodeError(String(parsed?.result ?? '') || r.stderr.trim() || `exit code ${r.exitCode}`, null);
    return { ok: false, message: `${fe.message}${fe.suggestedAction ? ` ${fe.suggestedAction}` : ''}` };
  }

  async listModels(): Promise<ModelInfo[]> {
    return CLAUDE_CODE_MODELS;
  }

  async generateResponse(): Promise<GenerateResult> {
    throw new FridayError('internal', 'The Claude Code provider is driven by the agent engine, not generateResponse().');
  }

  async streamResponse(): Promise<GenerateResult> {
    throw new FridayError('internal', 'The Claude Code provider is driven by the agent engine, not streamResponse().');
  }

  /** One-shot JSON output through `claude -p --json-schema` (no tools, no session saved). */
  async generateStructuredOutput<T>(req: { system: string; messages: Array<{ role: string; content: Array<{ type: string; text?: string }> }>; signal?: AbortSignal }, schema: z.ZodType<T>): Promise<T> {
    const st = await this.status();
    if (!st.found || !st.loggedIn || !st.path) throw new FridayError('credentials', st.message);
    const prompt = req.messages.flatMap((m) => m.content.map((c) => c.text ?? '')).join('\n\n');
    const jsonSchema = z.toJSONSchema(schema, { target: 'draft-7' }) as Record<string, unknown>;
    delete jsonSchema.$schema;
    const args = ['-p', prompt, '--output-format', 'json', '--json-schema', JSON.stringify(jsonSchema), '--system-prompt', req.system, '--tools', '', '--strict-mcp-config', '--setting-sources', 'user', '--disable-slash-commands', '--no-session-persistence', '--max-turns', '3'];
    const model = this.opts.model();
    if (model) args.push('--model', model);
    const r = await runProcess(st.path, args, { cwd: os.tmpdir(), timeoutMs: 300_000, env: claudeCodeEnv(), signal: req.signal, maxOutputChars: 2_000_000 });
    if (r.cancelled) throw new FridayError('cancelled', 'Cancelled');
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(r.stdout) as Record<string, unknown>;
    } catch {
      /* not JSON */
    }
    if (!parsed || parsed.is_error === true || r.exitCode !== 0) throw mapClaudeCodeError(String(parsed?.result ?? '') || r.stderr.trim() || `exit code ${r.exitCode}`, null);
    const result = schema.safeParse(parsed.structured_output);
    if (!result.success) throw new FridayError('provider', 'Claude Code did not return the expected structured output.', { details: result.error.message });
    return result.data;
  }
}
