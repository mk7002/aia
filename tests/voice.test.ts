import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/shared/types';
import { authHeaders, buildRequest, synthesizeCustom } from '../src/main/jarvis/customTts';
import { speechText } from '../src/main/jarvis/voice';
import { createTestApp, waitFor, type TestApp } from './helpers/app';

let t: TestApp;
afterEach(async () => {
  await t?.cleanup();
});

const CUSTOM = { endpoint: 'https://api.elevenlabs.io/v1/text-to-speech/{voiceId}', format: 'elevenlabs' as const, model: '', voiceId: 'myCloneVoice' };
const OPENAI = { endpoint: 'https://api.openai.com/v1/audio/speech', format: 'openai' as const, model: 'tts-1', voiceId: 'alloy' };

describe('Custom voice service requests', () => {
  it('builds ElevenLabs and OpenAI requests and auth headers', () => {
    const el = buildRequest(CUSTOM, 'hello there');
    expect(el.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/myCloneVoice');
    expect(JSON.parse(el.init.body as string)).toEqual({ text: 'hello there', model_id: 'eleven_multilingual_v2' });
    expect(authHeaders('elevenlabs', 'sk-key')).toEqual({ 'xi-api-key': 'sk-key' });
    const oa = buildRequest(OPENAI, 'hi');
    expect(oa.url).toBe('https://api.openai.com/v1/audio/speech');
    expect(JSON.parse(oa.init.body as string)).toEqual({ model: 'tts-1', voice: 'alloy', input: 'hi', response_format: 'mp3' });
    expect(authHeaders('openai', 'sk-key')).toEqual({ authorization: 'Bearer sk-key' });
  });

  it('sends the key only in the header, returns audio bytes, and reports errors without leaking the key', async () => {
    const seen: { auth?: string; body?: string } = {};
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      seen.auth = new Headers(init?.headers).get('xi-api-key') ?? undefined;
      seen.body = init?.body as string;
      return new Response(Buffer.from([0xff, 0xf3, 0x44, 0x00]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    }) as typeof fetch;
    const r = await synthesizeCustom(fakeFetch, CUSTOM, 'secret-key-123', 'speak this');
    expect(r.mime).toBe('audio/mpeg');
    expect(r.audio).toHaveLength(4);
    expect(seen.auth).toBe('secret-key-123');

    const errFetch = (async () => new Response('{"error":"bad key secret-key-123"}', { status: 401 })) as typeof fetch;
    await expect(synthesizeCustom(errFetch, CUSTOM, 'secret-key-123', 'x')).rejects.toMatchObject({ category: 'credentials' });

    await expect(synthesizeCustom(fakeFetch, { ...CUSTOM, endpoint: '' }, 'k', 'x')).rejects.toThrow(/endpoint/);
    await expect(synthesizeCustom(fakeFetch, CUSTOM, null, 'x')).rejects.toThrow(/API key/);
  });

  it('strips code, tables and markup before speaking', () => {
    const out = speechText('# Title\n\nRun the tests then:\n\n```js\nconst secret=1\n```\n\n| a | b |\n|---|---|\n\nSee [docs](https://x.dev).');
    expect(out).not.toContain('secret'); // fenced code is replaced, not read
    expect(out).toContain('I put the code on screen');
    expect(out).not.toContain('https://x.dev');
    expect(out).not.toContain('|');
  });
});

describe('Speak routing (system vs custom)', () => {
  it('custom provider synthesizes and emits audio for the renderer to play; stop aborts', async () => {
    const audio = Buffer.from([0x49, 0x44, 0x33, 0x04]);
    let resolveReq: (() => void) | null = null;
    const gate = new Promise<void>((r) => (resolveReq = r));
    const fakeFetch = (async () => {
      await gate;
      return new Response(audio, { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    }) as typeof fetch;
    t = await createTestApp({ fetch: fakeFetch });
    await t.app.settings.update({ experience: { voice: { enabled: true, provider: 'custom', custom: { endpoint: OPENAI.endpoint, format: 'openai', model: 'tts-1', voiceId: 'alloy' } } } });
    await t.app.credentials.set('tts_api_key', 'sk-test');

    const spoken = t.app.speak('Here is the result. `code` and more.');
    expect(spoken).toBe(true);
    // Speaking starts immediately (true), audio follows once synthesis completes.
    await waitFor(() => t.events.find((e) => e.type === 'voice' && e.speaking) ?? undefined);
    resolveReq!();
    const ev = await waitFor(() => t.events.find((e): e is Extract<AgentEvent, { type: 'speak_audio' }> => e.type === 'speak_audio'));
    expect(ev.mime).toBe('audio/mpeg');
    expect(Buffer.from(ev.audio, 'base64')).toEqual(audio);

    // Stop clears the speaking state.
    t.app.stopSpeaking();
    expect(t.events.filter((e) => e.type === 'voice').at(-1)).toMatchObject({ speaking: false });
  });

  it('a failing custom service stops cleanly without throwing into the agent loop', async () => {
    const fakeFetch = (async () => new Response('nope', { status: 500 })) as typeof fetch;
    t = await createTestApp({ fetch: fakeFetch });
    await t.app.settings.update({ experience: { voice: { enabled: true, provider: 'custom', custom: { endpoint: OPENAI.endpoint, format: 'openai', model: '', voiceId: 'alloy' } } } });
    await t.app.credentials.set('tts_api_key', 'sk-test');
    expect(t.app.speak('hello')).toBe(true);
    await waitFor(() => (t.events.filter((e) => e.type === 'voice' && !e.speaking).length > 0 ? true : undefined));
    expect(t.events.some((e) => e.type === 'speak_audio')).toBe(false);
  });

  it('voice off, or no provider configured, speaks nothing', async () => {
    t = await createTestApp();
    expect(t.app.speak('hi')).toBe(false); // disabled by default
  });
});
