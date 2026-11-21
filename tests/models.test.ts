import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryCredentialStore } from '../src/main/credentials/credentialStore';
import { FridayApp } from '../src/main/services/app';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { generateBriefing } from '../src/main/jarvis/briefing';
import { encodeModelChoice, modelForProvider } from '../src/shared/models';
import { createFakeFetch, jsonResponse, sseEvents, sseResponse } from './helpers/fakeAnthropic';
import { createTestApp } from './helpers/app';
import { tempDir } from './helpers/env';

const FAKE_CC = path.join(__dirname, 'helpers', 'fake-claude.cjs');
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe('model choice encoding', () => {
  it('only applies a choice to the provider it was made for', () => {
    expect(modelForProvider(encodeModelChoice('claude-code', 'opus'), 'claude-code')).toBe('opus');
    expect(modelForProvider(encodeModelChoice('claude-code', 'opus'), 'anthropic')).toBeNull();
    expect(modelForProvider('anthropic:claude-sonnet-5-5', 'anthropic')).toBe('claude-sonnet-5-5');
    expect(modelForProvider(null, 'anthropic')).toBeNull();
    expect(modelForProvider('garbage', 'anthropic')).toBeNull();
  });
});

describe('per-conversation model (API key)', () => {
  it('lists the account’s models, sends the chosen model, and falls back to the default', async () => {
    const { fetch, requests } = createFakeFetch((req) => {
      if (req.url.includes('/v1/models')) {
        return jsonResponse(200, { data: [{ type: 'model', id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z' }, { type: 'model', id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', created_at: '2026-01-01T00:00:00Z' }], has_more: false, first_id: 'a', last_id: 'b' });
      }
      return sseResponse(sseEvents([{ type: 'text', text: 'ok' }]));
    });
    const t = await createTestApp({ fetch });
    cleanups.push(t.cleanup);
    const h = createHandlers(t.app, {} as ShellDeps);
    const invoke = async (c: string, a?: unknown) => (await dispatch(h, t.app.logger, c as never, a as never)) as { ok: boolean; data?: unknown; error?: { message: string } };

    const models = (await invoke('chat:models')).data as { provider: string; source: string; options: Array<{ id: string; label: string; description: string }>; defaultId: string };
    expect(models).toMatchObject({ provider: 'anthropic', source: 'account', defaultId: 'claude-opus-5-5' });
    expect(models.options.map((o) => o.label)).toEqual(['Claude Opus 5.5', 'Claude Sonnet 5.5']);
    expect(models.options[1]!.description).toMatch(/everyday/);

    const conv = t.app.conversations.create('Model test');
    await (await t.app.engine.send({ conversationId: conv.id, text: 'hi' })).done;
    const sent = () => requests.filter((r) => r.url.includes('/v1/messages')).at(-1)!.body!.model;
    expect(sent()).toBe('claude-opus-5-5');

    const set = await invoke('chat:setModel', { id: conv.id, model: 'claude-sonnet-5-5' });
    expect((set.data as { model: string }).model).toBe('anthropic:claude-sonnet-5-5');
    await (await t.app.engine.send({ conversationId: conv.id, text: 'again' })).done;
    expect(sent()).toBe('claude-sonnet-5-5');

    expect((await invoke('chat:setModel', { id: conv.id, model: 'gpt-4o' })).ok).toBe(false);
    expect((await invoke('chat:setModel', { id: conv.id, model: 'opus' })).ok).toBe(false);
    await invoke('chat:setModel', { id: conv.id, model: null });
    await (await t.app.engine.send({ conversationId: conv.id, text: 'third' })).done;
    expect(sent()).toBe('claude-opus-5-5');
  });

  it('falls back to the known model list when the account list is unavailable', async () => {
    const t = await createTestApp({ apiKey: null });
    cleanups.push(t.cleanup);
    const m = await t.app.chatModels();
    expect(m.source).toBe('builtin');
    expect(m.options.map((o) => o.id)).toContain('claude-sonnet-5-5');
  });
});

describe('per-conversation model (Claude subscription)', () => {
  it('passes the chosen alias to Claude Code and ignores choices made for the API', async () => {
    const d = tempDir('friday-model-cc-');
    const app = await FridayApp.create({ dataDir: path.join(d.dir, 'FRIDAY'), appVersion: 'test', credentials: new MemoryCredentialStore(), emit: () => {}, claudeCodeBinary: FAKE_CC, fileLogging: false, scheduler: false });
    cleanups.push(async () => {
      await app.close();
      d.cleanup();
    });
    await app.settings.update({ ai: { provider: 'claude-code', claudeCodeModel: 'sonnet' } });
    const argv = () => (JSON.parse(readFileSync(path.join(app.paths.root, 'runtime', 'claude-code', 'last-invocation.json'), 'utf8')) as { argv: string[] }).argv;
    const modelArg = () => (argv().includes('--model') ? argv()[argv().indexOf('--model') + 1] : null);

    const m = await app.chatModels();
    expect(m).toMatchObject({ provider: 'claude-code', defaultLabel: 'Sonnet' });
    expect(m.options.map((o) => o.id)).toEqual(['opus', 'sonnet', 'haiku']);

    const conv = app.conversations.create('CC model');
    app.conversations.setModel(conv.id, 'anthropic:claude-haiku-5-5'); // made while on the API
    await (await app.engine.send({ conversationId: conv.id, text: 'hi' })).done;
    expect(modelArg()).toBe('sonnet');

    const h = createHandlers(app, {} as ShellDeps);
    expect((await dispatch(h, app.logger, 'chat:setModel', { id: conv.id, model: 'claude-opus-5-5' })).ok).toBe(false);
    expect((await dispatch(h, app.logger, 'chat:setModel', { id: conv.id, model: 'opus' })).ok).toBe(true);
    await (await app.engine.send({ conversationId: conv.id, text: 'again' })).done;
    expect(modelArg()).toBe('opus');
  });
});

describe('briefing', () => {
  it('no longer repeats today’s token count (the dashboard has a usage card)', async () => {
    const t = await createTestApp();
    cleanups.push(t.cleanup);
    t.app.usage.record({ provider: 'anthropic', model: 'claude-opus-5-5', inputTokens: 5000, outputTokens: 900, conversationId: null, taskId: null });
    const b = await generateBriefing(t.app);
    expect(b.items.some((i) => i.id === 'usage' || /tokens/.test(i.title))).toBe(false);
  });
});
