import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import type { Effort, WebSource } from '@shared/types';
import { FridayError } from '../core/errors';
import { nowIso } from '../core/util';
import type {
  AIProvider,
  ChatTurn,
  ContentPart,
  GenerateRequest,
  GenerateResult,
  ModelInfo,
  ProviderCapabilities,
  StopReason,
  StreamHandlers,
  ValidationResult,
} from './types';

type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
type BetaContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaToolUnion = Anthropic.Beta.Messages.BetaToolUnion;
type StreamParams = Anthropic.Beta.Messages.MessageCreateParamsStreaming;

export interface AnthropicProviderOptions {
  getApiKey: () => Promise<string | null>;
  timeoutMs: () => number;
  maxRetries: () => number;
  refusalFallback: () => boolean;
  /** Injected fetch (tests); defaults to the platform fetch. */
  fetch?: typeof fetch;
  baseURL?: string;
}

// ---------------------------------------------------------------- model capability rules

const FAMILY_RE = /^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/;

function modelGeneration(model: string): { family: string; major: number; minor: number } | null {
  const m = FAMILY_RE.exec(model);
  if (!m) return null;
  const major = Number(m[2]);
  // "claude-opus-4-8" → 4.8; "claude-opus-5" → 5.0; date suffixes (8 digits) are not a minor version.
  const minor = m[3] && m[3].length <= 2 ? Number(m[3]) : 0;
  return { family: m[1]!, major, minor };
}

/** Adaptive thinking + effort exist on Claude 4.6+ models (not Haiku 4.5). */
export function supportsAdaptiveThinking(model: string): boolean {
  const g = modelGeneration(model);
  if (!g) return false;
  if (g.major >= 5) return true;
  return g.major === 4 && g.minor >= 6 && g.family !== 'haiku';
}

export function effortLevelsFor(model: string): Effort[] {
  if (!supportsAdaptiveThinking(model)) return [];
  const g = modelGeneration(model)!;
  if (g.major === 4 && g.minor === 6) return ['low', 'medium', 'high', 'max'];
  return ['low', 'medium', 'high', 'xhigh', 'max'];
}

/** Server-side refusal fallback ("default" form) is offered on these models. */
export function supportsServerFallback(model: string): boolean {
  return /^claude-(opus-5-5|opus-5|fable-5-1|sonnet-5-5)$/.test(model);
}

function webToolVersion(model: string): '20260209' | '20250305' {
  const g = modelGeneration(model);
  if (g && (g.family === 'opus' || g.family === 'sonnet') && (g.major >= 5 || (g.major === 4 && g.minor >= 6))) return '20260209';
  return '20250305';
}

// ---------------------------------------------------------------- mapping

export function toAnthropicMessages(turns: ChatTurn[]): BetaMessageParam[] {
  return turns.map((t) => ({
    role: t.role,
    content: t.content.map((p): BetaContentBlockParam => {
      switch (p.type) {
        case 'text':
          return { type: 'text', text: p.text };
        case 'tool_call':
          return { type: 'tool_use', id: p.id, name: p.name, input: (p.input ?? {}) as Record<string, unknown> };
        case 'tool_result':
          return { type: 'tool_result', tool_use_id: p.toolCallId, content: p.content, is_error: p.isError ?? false };
        case 'opaque':
          return p.block as BetaContentBlockParam;
      }
    }),
  }));
}

function fromAnthropicContent(blocks: BetaContentBlock[]): { parts: ContentPart[]; sources: WebSource[] } {
  const parts: ContentPart[] = [];
  const sources: WebSource[] = [];
  for (const b of blocks) {
    if (b.type === 'text') parts.push({ type: 'text', text: b.text });
    else if (b.type === 'tool_use') parts.push({ type: 'tool_call', id: b.id, name: b.name, input: b.input });
    else {
      if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
        for (const r of b.content) {
          if (r.type === 'web_search_result') sources.push({ title: r.title, url: r.url, retrievedAt: nowIso() });
        }
      }
      // Thinking, server tool use/results, fallback markers: pass back unchanged within the run.
      parts.push({ type: 'opaque', provider: 'anthropic', kind: b.type, block: b });
    }
  }
  return { parts, sources };
}

function mapStopReason(r: string | null | undefined): StopReason {
  switch (r) {
    case 'end_turn':
    case 'tool_use':
    case 'max_tokens':
    case 'refusal':
    case 'pause_turn':
    case 'stop_sequence':
      return r;
    default:
      return 'other';
  }
}

/** Map SDK errors (most specific first) to FridayErrors with actionable messages. */
export function mapAnthropicError(err: unknown): FridayError {
  if (err instanceof FridayError) return err;
  if (err instanceof Anthropic.APIUserAbortError) return new FridayError('cancelled', 'Request cancelled');
  if (err instanceof Anthropic.AuthenticationError) {
    return new FridayError('credentials', 'The Anthropic API key was rejected (401).', { suggestedAction: 'Check or replace the API key in Settings → AI.' });
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return new FridayError('credentials', 'This API key is not permitted to use the requested model or feature (403).', {
      details: err.message,
      suggestedAction: 'Check your Anthropic Console workspace permissions, or choose another model.',
    });
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new FridayError('config', 'The configured model was not found (404).', { details: err.message, suggestedAction: 'Pick an available model in Settings → AI.' });
  }
  if (err instanceof Anthropic.RateLimitError) {
    const retryAfter = err.headers?.get?.('retry-after');
    return new FridayError('rate_limit', `Rate limited by the Anthropic API${retryAfter ? ` — retry after ${retryAfter}s` : ''}.`, {
      retryable: true,
      details: err.message,
      suggestedAction: 'Wait a moment and retry.',
    });
  }
  if (err instanceof Anthropic.BadRequestError) {
    const msg = err.message ?? '';
    if (/prompt is too long|context.*(length|window)|too many tokens/i.test(msg)) {
      return new FridayError('provider', 'The request exceeded the model context window.', { details: msg, suggestedAction: 'Start a new conversation or reduce attached content.' });
    }
    if (/credit balance|billing/i.test(msg)) {
      return new FridayError('provider', 'The Anthropic account has insufficient credit.', { details: msg, suggestedAction: 'Check billing in the Anthropic Console.' });
    }
    return new FridayError('provider', 'The Anthropic API rejected the request (400).', { details: msg });
  }
  if (err instanceof Anthropic.InternalServerError) {
    return new FridayError('provider', `The Anthropic API is temporarily unavailable (${err.status}).`, { retryable: true, details: err.message, suggestedAction: 'Retry in a moment.' });
  }
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new FridayError('timeout', 'The request to the Anthropic API timed out.', { retryable: true, suggestedAction: 'Retry, or increase the request timeout in Settings → AI.' });
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return new FridayError('network', 'Could not reach the Anthropic API.', { retryable: true, details: err.message, suggestedAction: 'Check your internet connection.' });
  }
  if (err instanceof Anthropic.APIError) {
    return new FridayError('provider', `Anthropic API error${err.status ? ` (${err.status})` : ''}.`, { retryable: (err.status ?? 0) >= 500, details: err.message });
  }
  if (err instanceof Error && err.name === 'AbortError') return new FridayError('cancelled', 'Request cancelled');
  // A stream can fail mid-flight (e.g. connection dropped, unparseable tool JSON).
  return new FridayError('provider', 'The response stream was interrupted.', {
    retryable: true,
    code: 'stream_interrupted',
    details: err instanceof Error ? err.message : String(err),
    suggestedAction: 'Retry the message.',
  });
}

// ---------------------------------------------------------------- provider

export class AnthropicProvider implements AIProvider {
  readonly id = 'anthropic';

  constructor(private readonly opts: AnthropicProviderOptions) {}

  private async client(): Promise<Anthropic> {
    const apiKey = await this.opts.getApiKey();
    if (!apiKey) {
      throw new FridayError('credentials', 'No Anthropic API key is configured.', {
        suggestedAction: 'Add your API key in Settings → AI. A Claude.ai subscription does not include API access; create a key at console.anthropic.com.',
      });
    }
    return new Anthropic({
      apiKey,
      timeout: this.opts.timeoutMs(),
      maxRetries: this.opts.maxRetries(),
      ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
      ...(this.opts.baseURL ? { baseURL: this.opts.baseURL } : {}),
    });
  }

  getProviderCapabilities(model: string): ProviderCapabilities {
    return {
      streaming: true,
      tools: true,
      structuredOutput: true,
      effortLevels: effortLevelsFor(model),
      webResearch: true,
      maxOutputTokens: 128_000,
    };
  }

  async validateConfiguration(model: string, signal?: AbortSignal): Promise<ValidationResult> {
    const client = await this.client();
    try {
      const info = await client.models.retrieve(model, {}, { signal, maxRetries: 0, timeout: 20_000 });
      return { ok: true, message: `Connected. Model ${info.display_name ?? info.id} is available.`, model: info.id };
    } catch (err) {
      const fe = mapAnthropicError(err);
      if (err instanceof Anthropic.NotFoundError) {
        return { ok: false, message: `Credentials are valid, but model "${model}" is not available to this key.` };
      }
      return { ok: false, message: fe.message + (fe.suggestedAction ? ` ${fe.suggestedAction}` : '') };
    }
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const client = await this.client();
    try {
      const out: ModelInfo[] = [];
      for await (const m of client.models.list({ limit: 100 }, { signal })) {
        out.push({ id: m.id, displayName: m.display_name ?? m.id });
        if (out.length >= 200) break;
      }
      return out;
    } catch (err) {
      throw mapAnthropicError(err);
    }
  }

  private buildParams(req: GenerateRequest): StreamParams & { betas?: string[] } {
    const tools: BetaToolUnion[] = (req.tools ?? []).map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema as Anthropic.Beta.Messages.BetaTool['input_schema'],
      eager_input_streaming: true,
    }));
    if (req.webResearch) {
      const v = webToolVersion(req.model);
      tools.push({ type: `web_search_${v}`, name: 'web_search', max_uses: 5 } as BetaToolUnion);
      tools.push({ type: v === '20260209' ? 'web_fetch_20260209' : 'web_fetch_20250910', name: 'web_fetch', max_uses: 5 } as BetaToolUnion);
    }
    const betas: string[] = [];
    const params: StreamParams & { betas?: string[]; fallbacks?: 'default' } = {
      model: req.model,
      max_tokens: req.maxTokens,
      // Stable instructions are cached; per-request context goes into the user turn.
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      messages: toAnthropicMessages(req.messages),
      stream: true,
    };
    if (tools.length) params.tools = tools;
    if (supportsAdaptiveThinking(req.model)) {
      params.thinking = { type: 'adaptive' };
      const levels = effortLevelsFor(req.model);
      if (req.effort && levels.includes(req.effort)) params.output_config = { effort: req.effort };
    }
    if (this.opts.refusalFallback() && supportsServerFallback(req.model)) {
      betas.push('server-side-fallback-2026-07-01');
      params.fallbacks = 'default';
    }
    if (betas.length) params.betas = betas;
    return params;
  }

  async streamResponse(req: GenerateRequest, handlers: StreamHandlers = {}): Promise<GenerateResult> {
    const client = await this.client();
    const params = this.buildParams(req);
    let final: BetaMessage;
    try {
      const stream = client.beta.messages.stream(params, { signal: req.signal });
      stream.on('streamEvent', (event) => {
        if (event.type === 'content_block_start') {
          const b = event.content_block;
          if (b.type === 'thinking' || b.type === 'redacted_thinking') handlers.onThinking?.();
          else if (b.type === 'tool_use') handlers.onToolInputStart?.(b.name);
          else if (b.type === 'server_tool_use') handlers.onServerTool?.(b.name);
        } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          handlers.onText?.(event.delta.text);
        }
      });
      final = await stream.finalMessage();
    } catch (err) {
      throw mapAnthropicError(err);
    }
    return this.toResult(final);
  }

  async generateResponse(req: GenerateRequest): Promise<GenerateResult> {
    // Streaming under the hood avoids HTTP timeouts on long outputs.
    return this.streamResponse(req, {});
  }

  async generateStructuredOutput<T>(req: Omit<GenerateRequest, 'tools'>, schema: z.ZodType<T>): Promise<T> {
    const client = await this.client();
    const params = this.buildParams({ ...req, tools: [], webResearch: false });
    const jsonSchema = z.toJSONSchema(schema, { target: 'draft-7' }) as Record<string, unknown>;
    delete jsonSchema.$schema;
    params.output_config = { ...(params.output_config ?? {}), format: { type: 'json_schema', schema: jsonSchema } };
    let final: BetaMessage;
    try {
      final = await client.beta.messages.stream(params, { signal: req.signal }).finalMessage();
    } catch (err) {
      throw mapAnthropicError(err);
    }
    if (final.stop_reason === 'refusal') throw new FridayError('provider', 'The model declined this request.');
    const text = final.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new FridayError('provider', 'The model did not return valid JSON.', { details: text.slice(0, 500) });
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new FridayError('provider', 'Structured output did not match the expected schema.', { details: parsed.error.message });
    return parsed.data;
  }

  private toResult(msg: BetaMessage): GenerateResult {
    const { parts, sources } = fromAnthropicContent(msg.content);
    const stopDetail =
      msg.stop_reason === 'refusal' && msg.stop_details && 'explanation' in msg.stop_details
        ? String((msg.stop_details as { explanation?: string | null }).explanation ?? '')
        : undefined;
    return {
      content: parts,
      stopReason: mapStopReason(msg.stop_reason),
      stopDetail,
      model: msg.model,
      usage: {
        inputTokens: msg.usage?.input_tokens ?? 0,
        outputTokens: msg.usage?.output_tokens ?? 0,
        cacheReadTokens: msg.usage?.cache_read_input_tokens ?? 0,
        cacheWriteTokens: msg.usage?.cache_creation_input_tokens ?? 0,
      },
      sources,
    };
  }
}
