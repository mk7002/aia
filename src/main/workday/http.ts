import { FridayError } from '../core/errors';
import { redact } from '../core/redact';

export type Fetch = typeof fetch;

/**
 * JSON request with retries: 429 honours Retry-After, 5xx and network errors back off
 * exponentially (max 4 attempts). The token goes only into the Authorization header and is
 * scrubbed from any error text.
 */
export async function requestJson<T>(
  fetchImpl: Fetch,
  url: string,
  init: { token?: string; method?: 'GET' | 'POST'; body?: URLSearchParams | string; headers?: Record<string, string>; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> },
): Promise<T> {
  const sleep = init.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let attempt = 0;
  for (;;) {
    attempt++;
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: init.method ?? 'GET',
        headers: { ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...(init.headers ?? {}) },
        body: init.body,
        signal: init.signal,
      });
    } catch (err) {
      if (attempt >= 4 || init.signal?.aborted) throw new FridayError('network', `Network error: ${redact((err as Error).message)}`, { retryable: true });
      await sleep(500 * 2 ** attempt);
      continue;
    }
    if (res.status === 429 && attempt < 4) {
      const wait = Math.min(60, Number(res.headers.get('retry-after') ?? '2') || 2);
      await sleep(wait * 1000);
      continue;
    }
    if (res.status >= 500 && attempt < 4) {
      await sleep(500 * 2 ** attempt);
      continue;
    }
    const text = await res.text();
    if (!res.ok) {
      const category = res.status === 401 || res.status === 403 ? 'credentials' : res.status === 429 ? 'rate_limit' : 'provider';
      throw new FridayError(category, `${new URL(url).host} returned ${res.status}`, { details: redact(text.slice(0, 500)) });
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new FridayError('provider', `${new URL(url).host} returned invalid JSON`);
    }
  }
}
