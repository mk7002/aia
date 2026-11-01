import os from 'node:os';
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

  async generateStructuredOutput<T>(): Promise<T> {
    throw new FridayError('internal', 'Structured output is not available through the Claude Code provider.');
  }
}
