// Fake Anthropic HTTP endpoint for tests: drives the real SDK through an injected fetch.

export interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

export type FakeHandler = (req: RecordedRequest, signal?: AbortSignal | null) => Response | Promise<Response>;

export function createFakeFetch(handler: FakeHandler): { fetch: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    const rec = { url, method: init?.method ?? 'GET', headers, body };
    requests.push(rec);
    return handler(rec, init?.signal);
  }) as typeof fetch;
  return { fetch: fake, requests };
}

export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'request-id': 'req_test', ...headers } });
}

export function errorResponse(status: number, type: string, message: string, headers: Record<string, string> = {}): Response {
  return jsonResponse(status, { type: 'error', error: { type, message } }, headers);
}

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown } | { type: 'thinking'; thinking: string; signature: string };

/** Build an SSE stream for a complete message. Text is split into a few deltas. */
export function sseEvents(blocks: Block[], stopReason = 'end_turn', model = 'claude-opus-5-5'): string[] {
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  const out: string[] = [];
  out.push(ev('message_start', { type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 42, output_tokens: 1 } } }));
  blocks.forEach((b, index) => {
    if (b.type === 'text') {
      out.push(ev('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }));
      const parts = b.text.match(/.{1,8}/gs) ?? [''];
      for (const p of parts) out.push(ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: p } }));
    } else if (b.type === 'thinking') {
      out.push(ev('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } }));
      out.push(ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } }));
    } else {
      out.push(ev('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }));
      out.push(ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }));
    }
    out.push(ev('content_block_stop', { type: 'content_block_stop', index }));
  });
  out.push(ev('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 17 } }));
  out.push(ev('message_stop', { type: 'message_stop' }));
  return out;
}

export function sseResponse(chunks: string[], opts: { failAfter?: number } = {}): Response {
  const encoder = new TextEncoder();
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (opts.failAfter !== undefined && i >= opts.failAfter) {
        controller.error(new TypeError('network connection lost'));
        return;
      }
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunks[i++]!));
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', 'request-id': 'req_test' } });
}

/** Scripted fake: each /v1/messages call takes the next response from the queue. */
export function scriptedMessages(responses: Array<() => Response>): { fetch: typeof fetch; requests: RecordedRequest[] } {
  let n = 0;
  return createFakeFetch((req) => {
    if (req.url.includes('/v1/models')) return jsonResponse(200, { id: 'claude-opus-5-5', type: 'model', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z' });
    const next = responses[n++];
    if (!next) return errorResponse(500, 'api_error', 'no scripted response left');
    return next();
  });
}
