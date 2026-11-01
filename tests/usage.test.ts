import { chmodSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openMemoryDatabase } from '../src/main/db/database';
import { ConversationRepo, UsageRepo } from '../src/main/db/repos';
import { createTestApp, type TestApp } from './helpers/app';
import { scriptedMessages, sseEvents, sseResponse } from './helpers/fakeAnthropic';

let t: TestApp | null = null;
afterEach(async () => {
  await t?.cleanup();
  t = null;
});

const reply = (text: string) => () => sseResponse(sseEvents([{ type: 'text', text }]));
const toolCall = () => () => sseResponse(sseEvents([{ type: 'tool_use', id: 'toolu_u', name: 'list_files', input: {} }], 'tool_use'));

describe('token usage', () => {
  it('records every model call with its conversation and summarises it', async () => {
    // Fake responses report 42 input / 17 output tokens each.
    const fake = scriptedMessages([toolCall(), reply('done'), reply('second answer')]);
    t = await createTestApp({ fetch: fake.fetch });
    const a = t.app.conversations.create('First');
    await t.app.engine.send({ conversationId: a.id, text: 'list my files' }).done;
    const b = t.app.conversations.create('Second');
    await t.app.engine.send({ conversationId: b.id, text: 'hello' }).done;

    const s = t.app.usage.summary();
    expect(s.allTime).toEqual({ inputTokens: 126, outputTokens: 51, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 3 });
    expect(s.today.calls).toBe(3);
    expect(s.daily).toHaveLength(14);
    expect(s.daily.at(-1)!.calls).toBe(3);
    expect(s.daily.slice(0, 13).every((d) => d.calls === 0)).toBe(true);
    expect(s.byModel).toEqual([expect.objectContaining({ provider: 'anthropic', model: 'claude-opus-5-5', calls: 3 })]);
    expect(s.byConversation.map((c) => [c.title, c.calls])).toEqual([['List my files', 2], ['Hello', 1]]);
    expect(t.app.usage.totalsSince(null, a.id)).toMatchObject({ inputTokens: 84, outputTokens: 34, calls: 2 });
    // The message itself carries the run's total too.
    expect(t.app.conversations.messages(a.id)[1]!.usage).toEqual({ inputTokens: 84, outputTokens: 34 });
  });

  it('records Claude Code runs including cached tokens', async () => {
    const fake = path.join(__dirname, 'helpers', 'fake-claude.cjs');
    chmodSync(fake, 0o755);
    const { FridayApp } = await import('../src/main/services/app');
    const { MemoryCredentialStore } = await import('../src/main/credentials/credentialStore');
    const { tempDir } = await import('./helpers/env');
    const d = tempDir('friday-usage-cc-');
    const app = await FridayApp.create({ dataDir: path.join(d.dir, 'FRIDAY'), appVersion: 'test', credentials: new MemoryCredentialStore(), claudeCodeBinary: fake, fileLogging: false });
    try {
      await app.settings.update({ ai: { provider: 'claude-code' } });
      const c = app.conversations.create('cc');
      await app.engine.send({ conversationId: c.id, text: 'MODE:chat hi' }).done;
      const s = app.usage.summary();
      expect(s.allTime).toMatchObject({ inputTokens: 120, outputTokens: 30, calls: 1 });
      expect(s.byModel[0]).toMatchObject({ provider: 'claude-code' });
    } finally {
      await app.close();
      d.cleanup();
    }
  });

  it('ignores empty records and keeps totals when a conversation is deleted', () => {
    const db = openMemoryDatabase();
    const usage = new UsageRepo(db);
    const conv = new ConversationRepo(db).create('gone');
    usage.record({ provider: 'anthropic', model: 'm', inputTokens: 0, outputTokens: 0, conversationId: null, taskId: null });
    usage.record({ provider: 'anthropic', model: 'm', inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, conversationId: conv.id, taskId: null });
    new ConversationRepo(db).delete(conv.id);
    const s = usage.summary();
    expect(s.allTime).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 0, calls: 1 });
    expect(s.byConversation).toEqual([]);
  });
});
