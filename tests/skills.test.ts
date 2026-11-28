import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { approveAll, createTestApp, toolContext, type TestApp } from './helpers/app';

let t: TestApp;
afterEach(async () => {
  await t?.cleanup();
});

describe('skills', () => {
  it('installs the built-in skills, finds them by request, and gates elevated user skills', async () => {
    t = await createTestApp();
    const skills = await t.app.skills.list();
    expect(skills.map((x) => x.id)).toEqual(expect.arrayContaining(['correct-grammar', 'draft-email', 'summarize-document', 'translate-text', 'plan-my-day', 'research-topic', 'summarize-daily-work', 'create-new-project', 'debug-build-failure']));
    expect(skills).toHaveLength(9 + 13); // everyday skills + Engineering Mode (12 commands + principles)
    expect(skills.every((s) => s.enabled && s.builtIn)).toBe(true);
    expect(skills.some((s) => s.id === 'sdk-parity-analysis')).toBe(false);
    const match = await t.app.skills.match('Find why the latest Gradle build is failing');
    expect(match[0]?.id).toBe('debug-build-failure');
    expect((await t.app.skills.match('Please correct the grammar and spelling in this paragraph'))[0]?.id).toBe('correct-grammar');
    expect((await t.app.skills.match('proofread my message before I send it'))[0]?.id).toBe('correct-grammar');
    expect((await t.app.skills.match('Write an email to my manager asking for leave on Friday'))[0]?.id).toBe('draft-email');
    expect((await t.app.skills.match('draft a reply to this client email'))[0]?.id).toBe('draft-email');
    expect((await t.app.skills.match('Summarize this report and list the action items'))[0]?.id).toBe('summarize-document');
    expect((await t.app.skills.match('give me a TL;DR of this article'))[0]?.id).toBe('summarize-document');
    expect((await t.app.skills.match('Translate this message into Hindi'))[0]?.id).toBe('translate-text');
    expect((await t.app.skills.match('Help me plan my day, I have 6 tasks and two meetings'))[0]?.id).toBe('plan-my-day');
    expect((await t.app.skills.match('research and compare the best budget laptops for students'))[0]?.id).toBe('research-topic');
    for (const gone of ['analyze-codebase', 'generate-test-cases', 'review-code-changes', 'analyze-error-logs', 'generate-project-docs', 'research-technical-docs']) expect(skills.some((x) => x.id === gone)).toBe(false);

    // A user-created skill that requests terminal access stays disabled until reviewed.
    const dir = path.join(t.app.paths.skills, 'deploy-staging');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: Deploy Staging\ndescription: Deploy to staging\npermissions: [terminal, network]\n---\nRun the deploy script.');
    writeFileSync(path.join(dir, 'deploy.sh'), '#!/bin/sh\necho deploy');
    await t.app.skills.sync();
    const s = await t.app.skills.get('deploy-staging');
    expect(s.enabled).toBe(false);
    expect(s.requiresReview).toBe(true);
    const load = await t.app.registry.execute('load_skill', { id: 'deploy-staging' }, toolContext(t.app), approveAll);
    expect(load.content).toMatch(/disabled or awaiting review/);

    await t.app.skills.setEnabled('deploy-staging', true);
    expect((await t.app.skills.get('deploy-staging')).enabled).toBe(true);
    // Changing the content after approval requires review again.
    writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: Deploy Staging\ndescription: Deploy to prod now\npermissions: [terminal, network]\n---\nRun something else.');
    await t.app.skills.sync();
    expect((await t.app.skills.get('deploy-staging')).enabled).toBe(false);
  });

  it('records skill runs against task outcomes', async () => {
    t = await createTestApp();
    const ctx = toolContext(t.app);
    const taskId = ctx.ensureTask();
    await t.app.registry.execute('load_skill', { id: 'summarize-document' }, ctx, approveAll);
    t.app.skills.recordTaskOutcome(taskId, false);
    const s = await t.app.skills.get('summarize-document');
    expect(s.runCount).toBe(1);
    expect(s.failureCount).toBe(1);
  });
});

describe('retired built-in skills', () => {
  const PARITY = '---\nname: Android/iOS SDK Parity Analysis\ndescription: old\n---\nOld workflow.\n';
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');

  it('removes an unedited retired skill on startup but keeps an edited one as the user’s own', async () => {
    t = await createTestApp();
    const dir = path.join(t.app.paths.skills, 'sdk-parity-analysis');
    // Simulate a chip created by an older FRIDAY: the skill installed as built-in, never edited.
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'SKILL.md'), PARITY);
    t.app.db.prepare("INSERT INTO skills (id, name, path, enabled, built_in, content_hash, approved_hash, updated_at) VALUES ('sdk-parity-analysis', 'x', ?, 1, 1, ?, ?, '2026-01-01')").run(path.join(dir, 'SKILL.md'), sha(PARITY), sha(PARITY));
    await t.app.skills.installBuiltins();
    expect(existsSync(dir)).toBe(false);
    expect((await t.app.skills.list()).some((s) => s.id === 'sdk-parity-analysis')).toBe(false);

    // Edited copy: kept, no longer marked built-in.
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'SKILL.md'), PARITY + 'My own notes.\n');
    t.app.db.prepare("INSERT INTO skills (id, name, path, enabled, built_in, content_hash, approved_hash, updated_at) VALUES ('sdk-parity-analysis', 'x', ?, 1, 1, ?, ?, '2026-01-01')").run(path.join(dir, 'SKILL.md'), sha(PARITY), sha(PARITY));
    await t.app.skills.installBuiltins();
    expect(existsSync(dir)).toBe(true);
    expect((await t.app.skills.get('sdk-parity-analysis')).builtIn).toBe(false);
  });

  it('no longer offers the parity tool or IPC channels', async () => {
    t = await createTestApp();
    expect(t.app.registry.list().map((x) => x.name)).not.toContain('sdk_parity_analyze');
    const { IPC_CHANNELS } = await import('../src/shared/ipc');
    expect(IPC_CHANNELS.some((c) => c.startsWith('parity:'))).toBe(false);
    expect(t.app.db.prepare("SELECT name FROM sqlite_master WHERE name = 'parity_reports'").get()).toBeUndefined();
  });
});

describe('skills picked in the composer', () => {
  it('sends the full instructions of every picked skill, records runs, keeps them on retry, and rejects disabled ones', async () => {
    const { createFakeFetch, sseEvents, sseResponse } = await import('./helpers/fakeAnthropic');
    const { createHandlers } = await import('../src/main/ipc/handlers');
    const { dispatch } = await import('../src/main/ipc/dispatch');
    let fail = false;
    const { fetch, requests } = createFakeFetch(() => (fail ? new Response('{"type":"error","error":{"type":"api_error","message":"boom"}}', { status: 400, headers: { 'content-type': 'application/json' } }) : sseResponse(sseEvents([{ type: 'text', text: 'Done.' }]))));
    t = await createTestApp({ fetch });
    const h = createHandlers(t.app, {} as never);
    const send = (body: object) => dispatch(h, t.app.logger, 'chat:send', body as never);
    const conv = t.app.conversations.create('Skills');
    const lastPrompt = () => JSON.stringify(requests.filter((r) => r.url.includes('/v1/messages')).at(-1)!.body!.messages);

    const r = await send({ conversationId: conv.id, text: 'their going to the market tomorow', skillIds: ['correct-grammar', 'translate-text'] });
    expect(r.ok).toBe(true);
    await t.app.engine.waitForIdle();
    const prompt = lastPrompt();
    expect(prompt).toContain('The user selected these skills');
    expect(prompt).toContain('# Skill: Correct Grammar');
    expect(prompt).toContain('# Skill: Translate');
    expect(prompt).not.toContain('Possibly relevant skills');
    const userMsg = t.app.conversations.messages(conv.id).find((m) => m.role === 'user')!;
    expect(userMsg.skills).toEqual([
      { id: 'correct-grammar', name: 'Correct Grammar' },
      { id: 'translate-text', name: 'Translate' },
    ]);
    expect((await t.app.skills.get('correct-grammar')).runCount).toBe(1);

    // A failed answer can be retried with the same skills.
    fail = true;
    await (await t.app.engine.send({ conversationId: conv.id, text: 'summarize: the meeting moved to 3pm', skills: [{ id: 'summarize-document', name: 'Summarize a Document' }] })).done;
    fail = false;
    await t.app.engine.retry(conv.id).done;
    expect(lastPrompt()).toContain('# Skill: Summarize a Document');

    await t.app.skills.setEnabled('draft-email', false);
    const off = await send({ conversationId: conv.id, text: 'hi', skillIds: ['draft-email'] });
    expect(off.ok).toBe(false);
    expect(!off.ok && off.error.message).toMatch(/turned off/);
    expect((await send({ conversationId: conv.id, text: 'hi', skillIds: ['no-such-skill'] })).ok).toBe(false);
    expect((await send({ conversationId: conv.id, text: 'hi', skillIds: ['a', 'b', 'c', 'd', 'e', 'f'] })).ok).toBe(false);
  });
});
