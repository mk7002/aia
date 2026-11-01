import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AnthropicProvider, effortLevelsFor, supportsAdaptiveThinking, toAnthropicMessages } from '../src/main/providers/anthropic';
import { FridayError } from '../src/main/core/errors';
import { createFakeFetch, errorResponse, jsonResponse, sseEvents, sseResponse } from './helpers/fakeAnthropic';

const KEY = 'sk-ant-test-0123456789abcdefghij';

function provider(fetchImpl: typeof fetch, opts: { key?: string | null; timeoutMs?: number; maxRetries?: number; fallback?: boolean } = {}) {
  return new AnthropicProvider({
    getApiKey: async () => (opts.key === undefined ? KEY : opts.key),
    timeoutMs: () => opts.timeoutMs ?? 5000,
    maxRetries: () => opts.maxRetries ?? 0,
    refusalFallback: () => opts.fallback ?? true,
    fetch: fetchImpl,
    baseURL: 'https://api.test.local',
  });
}

const baseReq = { model: 'claude-opus-5-5', system: 'You are FRIDAY.', messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }], maxTokens: 1000 };

async function expectFridayError(p: Promise<unknown>, category: string): Promise<FridayError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(FridayError);
    expect((err as FridayError).category).toBe(category);
    return err as FridayError;
  }
  throw new Error('expected rejection');
}

describe('AnthropicProvider configuration', () => {
  it('validates a working configuration by retrieving the model', async () => {
    const { fetch, requests } = createFakeFetch(() => jsonResponse(200, { id: 'claude-opus-5-5', type: 'model', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z' }));
    const res = await provider(fetch).validateConfiguration('claude-opus-5-5');
    expect(res.ok).toBe(true);
    expect(res.message).toMatch(/Claude Opus 5.5/);
    expect(requests[0]!.url).toContain('/v1/models/claude-opus-5-5');
    // This SDK version sends the configured API key as a bearer token.
    expect(requests[0]!.headers['x-api-key'] ?? requests[0]!.headers['authorization']).toContain(KEY);
  });

  it('reports missing credentials without making a request', async () => {
    const { fetch, requests } = createFakeFetch(() => jsonResponse(200, {}));
    const err = await expectFridayError(provider(fetch, { key: null }).streamResponse(baseReq, {}), 'credentials');
    expect(err.suggestedAction).toMatch(/subscription does not include API access/);
    expect(requests).toHaveLength(0);
  });

  it('reports invalid credentials (401)', async () => {
    const { fetch } = createFakeFetch(() => errorResponse(401, 'authentication_error', 'invalid x-api-key'));
    const res = await provider(fetch).validateConfiguration('claude-opus-5-5');
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/rejected/);
    await expectFridayError(provider(fetch).streamResponse(baseReq, {}), 'credentials');
  });

  it('reports an unsupported model identifier (404) distinctly', async () => {
    const { fetch } = createFakeFetch(() => errorResponse(404, 'not_found_error', 'model: claude-nope'));
    const res = await provider(fetch).validateConfiguration('claude-nope');
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/not available to this key/);
  });
});

describe('AnthropicProvider streaming', () => {
  it('streams text deltas and returns the final message', async () => {
    const { fetch, requests } = createFakeFetch(() => sseResponse(sseEvents([{ type: 'text', text: 'Hello from a mocked Claude stream.' }])));
    const deltas: string[] = [];
    const res = await provider(fetch).streamResponse(baseReq, { onText: (d) => deltas.push(d) });
    expect(deltas.join('')).toBe('Hello from a mocked Claude stream.');
    expect(deltas.length).toBeGreaterThan(1);
    expect(res.stopReason).toBe('end_turn');
    expect(res.content).toEqual([{ type: 'text', text: 'Hello from a mocked Claude stream.' }]);
    expect(res.usage.inputTokens).toBe(42);

    const body = requests[0]!.body!;
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.thinking).toEqual({ type: 'adaptive' });
    expect(body.temperature).toBeUndefined();
    expect(body.fallbacks).toBe('default');
    expect(requests[0]!.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
  });

  it('returns tool calls and sets eager input streaming on client tools', async () => {
    const { fetch, requests } = createFakeFetch(() =>
      sseResponse(sseEvents([{ type: 'text', text: 'Reading.' }, { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } }], 'tool_use')),
    );
    const started: string[] = [];
    const res = await provider(fetch).streamResponse(
      { ...baseReq, effort: 'high', tools: [{ name: 'read_file', description: 'Read a file', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }] },
      { onToolInputStart: (n) => started.push(n) },
    );
    expect(res.stopReason).toBe('tool_use');
    expect(res.content[1]).toEqual({ type: 'tool_call', id: 'toolu_1', name: 'read_file', input: { path: 'a.ts' } });
    expect(started).toEqual(['read_file']);
    const tools = requests[0]!.body!.tools as Array<Record<string, unknown>>;
    expect(tools[0]!.eager_input_streaming).toBe(true);
    expect(requests[0]!.body!.output_config).toEqual({ effort: 'high' });
  });

  it('preserves thinking blocks as opaque parts so they can be passed back unchanged', async () => {
    const { fetch } = createFakeFetch(() => sseResponse(sseEvents([{ type: 'thinking', thinking: '', signature: 'sig123' }, { type: 'text', text: 'Done' }])));
    let thinking = false;
    const res = await provider(fetch).streamResponse(baseReq, { onThinking: () => (thinking = true) });
    expect(thinking).toBe(true);
    expect(res.content[0]).toMatchObject({ type: 'opaque', kind: 'thinking' });
    const roundTrip = toAnthropicMessages([{ role: 'assistant', content: res.content }]);
    expect((roundTrip[0]!.content as Array<{ type: string; signature?: string }>)[0]).toMatchObject({ type: 'thinking', signature: 'sig123' });
  });

  it('maps an interrupted stream to a retryable provider error', async () => {
    const { fetch } = createFakeFetch(() => sseResponse(sseEvents([{ type: 'text', text: 'partial output that will be cut' }]), { failAfter: 3 }));
    const deltas: string[] = [];
    const err = await expectFridayError(provider(fetch).streamResponse(baseReq, { onText: (d) => deltas.push(d) }), 'provider');
    expect(err.retryable).toBe(true);
    expect(deltas.length).toBeGreaterThan(0);
  });

  it('maps rate limits (429) with retry-after, honouring the bounded retry setting', async () => {
    const { fetch, requests } = createFakeFetch(() => errorResponse(429, 'rate_limit_error', 'slow down', { 'retry-after': '0' }));
    const err = await expectFridayError(provider(fetch, { maxRetries: 1 }).streamResponse(baseReq, {}), 'rate_limit');
    expect(err.retryable).toBe(true);
    expect(err.message).toMatch(/retry after 0s/);
    expect(requests).toHaveLength(2); // initial + exactly one retry
  });

  it('maps server errors (500/529) to retryable provider errors', async () => {
    const { fetch } = createFakeFetch(() => errorResponse(529, 'overloaded_error', 'Overloaded'));
    const err = await expectFridayError(provider(fetch).streamResponse(baseReq, {}), 'provider');
    expect(err.retryable).toBe(true);
  });

  it('maps context-window errors to an actionable message', async () => {
    const { fetch } = createFakeFetch(() => errorResponse(400, 'invalid_request_error', 'prompt is too long: 2000000 tokens > 1000000 maximum'));
    const err = await expectFridayError(provider(fetch).streamResponse(baseReq, {}), 'provider');
    expect(err.message).toMatch(/context window/);
  });

  it('times out a request that never responds', async () => {
    const { fetch } = createFakeFetch((_req, signal) => new Promise<Response>((_res, rej) => signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))));
    await expectFridayError(provider(fetch, { timeoutMs: 150 }).streamResponse(baseReq, {}), 'timeout');
  });

  it('cancels when the caller aborts', async () => {
    const { fetch } = createFakeFetch((_req, signal) => new Promise<Response>((_res, rej) => signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))));
    const ac = new AbortController();
    const p = provider(fetch).streamResponse({ ...baseReq, signal: ac.signal }, {});
    setTimeout(() => ac.abort(), 50);
    await expectFridayError(p, 'cancelled');
  });
});

describe('structured output', () => {
  it('requests a JSON schema format and validates the result', async () => {
    const { fetch, requests } = createFakeFetch(() => sseResponse(sseEvents([{ type: 'text', text: '{"title":"Gradle fix"}' }])));
    const out = await provider(fetch).generateStructuredOutput(baseReq, z.object({ title: z.string() }));
    expect(out).toEqual({ title: 'Gradle fix' });
    const format = (requests[0]!.body!.output_config as { format: { type: string } }).format;
    expect(format.type).toBe('json_schema');
  });

  it('rejects output that does not match the schema', async () => {
    const { fetch } = createFakeFetch(() => sseResponse(sseEvents([{ type: 'text', text: '{"nope":1}' }])));
    await expectFridayError(provider(fetch).generateStructuredOutput(baseReq, z.object({ title: z.string() })), 'provider');
  });
});

describe('model capability rules', () => {
  it('enables adaptive thinking only on models that support it', () => {
    expect(supportsAdaptiveThinking('claude-opus-5-5')).toBe(true);
    expect(supportsAdaptiveThinking('claude-sonnet-4-6')).toBe(true);
    expect(supportsAdaptiveThinking('claude-haiku-4-5')).toBe(false);
    expect(supportsAdaptiveThinking('claude-sonnet-4-5-20250929')).toBe(false);
    expect(supportsAdaptiveThinking('some-other-model')).toBe(false);
    expect(effortLevelsFor('claude-opus-4-6')).not.toContain('xhigh');
  });

  it('omits fallbacks and thinking for older models', async () => {
    const { fetch, requests } = createFakeFetch(() => sseResponse(sseEvents([{ type: 'text', text: 'ok' }])));
    await provider(fetch).streamResponse({ ...baseReq, model: 'claude-haiku-4-5', effort: 'high' }, {});
    expect(requests[0]!.body!.thinking).toBeUndefined();
    expect(requests[0]!.body!.fallbacks).toBeUndefined();
    expect(requests[0]!.body!.output_config).toBeUndefined();
  });
});
