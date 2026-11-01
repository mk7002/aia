import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FridayApp } from '../../src/main/services/app';
import { MemoryCredentialStore } from '../../src/main/credentials/credentialStore';
import type { AgentEvent } from '../../src/shared/types';
import { tempDir } from '../helpers/env';

// Opt-in live tests against the real Claude API. They cost a small amount of API usage.
// Run with:  ANTHROPIC_API_KEY=sk-ant-... npm run test:live
const key = process.env.ANTHROPIC_API_KEY;

describe.skipIf(!key)('live Claude API', () => {
  let app: FridayApp;
  let cleanup: () => void;
  const events: AgentEvent[] = [];

  beforeAll(async () => {
    const t = tempDir('friday-live-');
    cleanup = t.cleanup;
    app = await FridayApp.create({ dataDir: path.join(t.dir, 'FRIDAY'), appVersion: 'live-test', credentials: new MemoryCredentialStore(), envApiKey: key, emit: (e) => events.push(e), fileLogging: false });
    if (process.env.FRIDAY_LIVE_MODEL) await app.settings.update({ ai: { model: process.env.FRIDAY_LIVE_MODEL } });
    await app.settings.update({ ai: { effort: 'low', maxOutputTokens: 4000 } });
  });
  afterAll(async () => {
    await app?.close();
    cleanup?.();
  });

  it('validates the configured model', async () => {
    const status = await app.testProvider();
    expect(status.lastCheck?.ok, status.lastCheck?.message).toBe(true);
  });

  it('streams a chat response', async () => {
    const c = app.conversations.create('live');
    await app.engine.send({ conversationId: c.id, text: 'Reply with exactly the word: PONG' }).done;
    const msgs = app.conversations.messages(c.id);
    expect(msgs[1]!.status, JSON.stringify(msgs[1]!.error)).toBe('complete');
    expect(msgs[1]!.text.toUpperCase()).toContain('PONG');
    expect(events.some((e) => e.type === 'text_delta')).toBe(true);
  });

  it('uses a tool and reports the real result', async () => {
    writeFileSync(path.join(app.workspaceDir(), 'secret-number.txt'), 'The number is 4817.\n');
    const c = app.conversations.create('live tools');
    await app.engine.send({ conversationId: c.id, text: 'Read secret-number.txt in the workspace with read_file and tell me the number.' }).done;
    const msg = app.conversations.messages(c.id)[1]!;
    expect(msg.tools?.some((t) => t.tool === 'read_file' && t.status === 'succeeded')).toBe(true);
    expect(msg.text).toContain('4817');
  });
});

// Opt-in live test through your Claude subscription (Claude Code must be installed and signed in).
// Run with:  FRIDAY_LIVE_CLAUDE_CODE=1 npm run test:live   (uses a little of your plan's usage)
describe.skipIf(!process.env.FRIDAY_LIVE_CLAUDE_CODE)('live Claude Code (subscription)', () => {
  let app: FridayApp;
  let cleanup: () => void;

  beforeAll(async () => {
    const t = tempDir('friday-live-cc-');
    cleanup = t.cleanup;
    app = await FridayApp.create({ dataDir: path.join(t.dir, 'FRIDAY'), appVersion: 'live-test', credentials: new MemoryCredentialStore(), fileLogging: false });
    await app.settings.update({ ai: { provider: 'claude-code', effort: 'low' } });
  });
  afterAll(async () => {
    await app?.close();
    cleanup?.();
  });

  it('is installed, signed in and answers', async () => {
    const status = await app.testProvider();
    expect(status.lastCheck?.ok, status.lastCheck?.message).toBe(true);
  });

  it('uses a FRIDAY tool through the bridge and reports the real result', async () => {
    writeFileSync(path.join(app.workspaceDir(), 'secret-number.txt'), 'The number is 4817.\n');
    const c = app.conversations.create('live cc tools');
    await app.engine.send({ conversationId: c.id, text: 'Read secret-number.txt in the workspace with the read_file tool and tell me the number.' }).done;
    const msg = app.conversations.messages(c.id)[1]!;
    expect(msg.status, JSON.stringify(msg.error)).toBe('complete');
    expect(msg.tools?.some((t) => t.tool === 'read_file' && t.status === 'succeeded')).toBe(true);
    expect(msg.text).toContain('4817');
  });
});
