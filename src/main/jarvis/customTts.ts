import type { ExperienceSettings } from '@shared/types';
import { FridayError } from '../core/errors';
import { redact } from '../core/redact';

export type TtsFetch = typeof fetch;
type CustomVoice = ExperienceSettings['voice']['custom'];

export interface SynthResult {
  /** Audio bytes. */
  audio: Buffer;
  mime: string;
}

/** Build the request for an OpenAI-compatible or ElevenLabs-compatible TTS endpoint. */
export function buildRequest(cfg: CustomVoice, text: string): { url: string; init: RequestInit; mime: string } {
  if (cfg.format === 'elevenlabs') {
    // POST /v1/text-to-speech/{voiceId}  { text, model_id }  → audio/mpeg
    const url = cfg.endpoint.includes('{voiceId}') ? cfg.endpoint.replace('{voiceId}', encodeURIComponent(cfg.voiceId)) : `${cfg.endpoint.replace(/\/$/, '')}/${encodeURIComponent(cfg.voiceId)}`;
    return {
      url,
      mime: 'audio/mpeg',
      init: { method: 'POST', headers: { 'content-type': 'application/json', accept: 'audio/mpeg' }, body: JSON.stringify({ text, model_id: cfg.model || 'eleven_multilingual_v2' }) },
    };
  }
  // OpenAI-compatible: POST /v1/audio/speech  { model, voice, input }  → audio/mpeg
  return {
    url: cfg.endpoint,
    mime: 'audio/mpeg',
    init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: cfg.model || 'tts-1', voice: cfg.voiceId || 'alloy', input: text, response_format: 'mp3' }) },
  };
}

/** How the API key is sent, per service shape. */
export function authHeaders(format: CustomVoice['format'], key: string): Record<string, string> {
  return format === 'elevenlabs' ? { 'xi-api-key': key } : { authorization: `Bearer ${key}` };
}

/**
 * Synthesize speech through the user's own TTS service. The text is sent to the configured
 * endpoint with the user's key (stored encrypted, never exposed). Audio bytes come back for the
 * renderer to play. Off unless the user opts in.
 */
export async function synthesizeCustom(fetchImpl: TtsFetch, cfg: CustomVoice, key: string | null, text: string, signal?: AbortSignal): Promise<SynthResult> {
  if (!cfg.endpoint) throw new FridayError('config', 'Set the custom voice service endpoint in Settings → Experience.');
  if (!key) throw new FridayError('credentials', 'Add the API key for your voice service in Settings → Experience.');
  const { url, init, mime } = buildRequest(cfg, text);
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, headers: { ...(init.headers as Record<string, string>), ...authHeaders(cfg.format, key) }, signal });
  } catch (err) {
    throw new FridayError('network', `Voice service request failed: ${redact((err as Error).message)}`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new FridayError(res.status === 401 || res.status === 403 ? 'credentials' : 'provider', `Voice service returned ${res.status}`, { details: redact(body.slice(0, 300)) });
  }
  const audio = Buffer.from(await res.arrayBuffer());
  if (!audio.length) throw new FridayError('provider', 'The voice service returned no audio.');
  return { audio, mime: res.headers.get('content-type')?.split(';')[0] || mime };
}
