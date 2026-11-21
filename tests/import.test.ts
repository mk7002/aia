import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/shared/types';
import { MemoryCredentialStore } from '../src/main/credentials/credentialStore';
import { FridayApp } from '../src/main/services/app';
import { cleanUserText, loadClaudeCode, parseClaudeCodeSession } from '../src/main/importers/claudeCode';
import { loadClaudeAiExport, parseClaudeAiConversations, parseClaudeAiProjects } from '../src/main/importers/claudeAi';
import { distillTranscript } from '../src/main/importers/importService';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { createFakeFetch, sseEvents, sseResponse } from './helpers/fakeAnthropic';
import { createTestApp, waitFor, type TestApp } from './helpers/app';
import { tempDir } from './helpers/env';

// Assembled at runtime so secret scanners don't flag the fixture.
const FAKE_KEY = ['sk', 'ant', 'api03', 'Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lz'].join('-');
const FAKE_CC = path.join(__dirname, 'helpers', 'fake-claude.cjs');

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});
function dir(prefix: string): string {
  const t = tempDir(prefix);
  cleanups.push(t.cleanup);
  return t.dir;
}

/** A claude.ai export folder (conversations.json + projects.json), optionally zipped. */
async function claudeAiExport(opts: { zip?: boolean; nested?: boolean } = {}): Promise<string> {
  const root = dir('friday-cai-');
  const base = opts.nested ? path.join(root, 'data-2026-11-01') : root;
  await fs.mkdir(base, { recursive: true });
  const conversations = [
    {
      uuid: 'conv-1',
      name: 'Setting up my monorepo',
      created_at: '2026-09-01T10:00:00Z',
      updated_at: '2026-09-01T10:30:00Z',
      chat_messages: [
        { sender: 'human', text: 'I always use pnpm, never npm. Help me set up a Turborepo monorepo.', created_at: '2026-09-01T10:00:00Z', attachments: [] },
        { sender: 'assistant', text: '', content: [{ type: 'text', text: 'Sure — here is a pnpm workspace layout.' }], created_at: '2026-09-01T10:01:00Z' },
        { sender: 'human', text: `my key is ${FAKE_KEY}`, created_at: '2026-09-01T10:02:00Z', attachments: [{ file_name: 'notes.txt', extracted_content: 'ferrite is my Rust CLI' }] },
      ],
    },
    { uuid: 'conv-empty', name: 'Empty', created_at: '2026-09-02T00:00:00Z', chat_messages: [] },
    {
      uuid: 'conv-2',
      name: '',
      created_at: '2026-10-05T08:00:00Z',
      chat_messages: [
        { sender: 'human', text: 'What is a good name for a cat?', created_at: '2026-10-05T08:00:00Z' },
        { sender: 'assistant', text: 'Miso.', created_at: '2026-10-05T08:00:05Z' },
      ],
    },
  ];
  const projects = [{ name: 'Ferrite', description: 'A Rust CLI', prompt_template: 'Answer tersely.', docs: [{ filename: 'design.md', content: 'Ferrite uses clap and tokio.' }] }];
  await fs.writeFile(path.join(base, 'conversations.json'), JSON.stringify(conversations));
  await fs.writeFile(path.join(base, 'projects.json'), JSON.stringify(projects));
  await fs.writeFile(path.join(base, 'users.json'), JSON.stringify([{ email_address: 'me@example.com' }]));
  if (!opts.zip) return root;
  const zip = path.join(dir('friday-zip-'), 'export.zip');
  execFileSync('/usr/bin/zip', ['-qr', zip, '.'], { cwd: root });
  return zip;
}

/** A ~/.claude-style folder with one project: memory notes, a transcript, and a sidechain. */
async function claudeCodeHome(): Promise<string> {
  const root = dir('friday-cch-');
  const proj = path.join(root, 'projects', '-Users-me-work-ferrite');
  await fs.mkdir(path.join(proj, 'memory'), { recursive: true });
  await fs.writeFile(path.join(root, 'CLAUDE.md'), 'Always answer in British English.\n');
  await fs.writeFile(path.join(proj, 'memory', 'MEMORY.md'), '- [Ferrite](ferrite.md) — Rust CLI\n');
  await fs.writeFile(path.join(proj, 'memory', 'ferrite.md'), 'Ferrite builds with `cargo build --release`.\n');
  const lines = [
    { type: 'user', sessionId: 's-1', cwd: '/Users/me/work/ferrite', timestamp: '2026-10-10T09:00:00Z', message: { role: 'user', content: '<system-reminder>ignore me</system-reminder>Add a --json flag. I use pnpm for the docs site.' } },
    { type: 'assistant', sessionId: 's-1', timestamp: '2026-10-10T09:00:05Z', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'secret thoughts' }, { type: 'text', text: 'Adding the flag.' }] } },
    { type: 'assistant', sessionId: 's-1', timestamp: '2026-10-10T09:00:06Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: {} }] } },
    { type: 'user', sessionId: 's-1', timestamp: '2026-10-10T09:00:07Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
    { type: 'assistant', sessionId: 's-1', timestamp: '2026-10-10T09:00:08Z', message: { role: 'assistant', content: [{ type: 'text', text: `Done. Token was ${FAKE_KEY}` }] } },
    { type: 'user', isSidechain: true, sessionId: 's-1', timestamp: '2026-10-10T09:00:09Z', message: { role: 'user', content: 'subagent prompt' } },
    { type: 'ai-title', aiTitle: 'Add JSON output flag' },
    'not json at all',
  ];
  await fs.writeFile(path.join(proj, 's-1.jsonl'), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n'));
  // A session with no human text is ignored.
  await fs.writeFile(path.join(proj, 's-2.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }));
  return root;
}

describe('claude.ai export parsing', () => {
  it('parses conversations defensively, redacts secrets and keeps attachments', () => {
    const { conversations, skipped } = parseClaudeAiConversations([
      { uuid: 'a', name: 'X', created_at: '2026-01-01T00:00:00Z', chat_messages: [{ sender: 'human', text: `k ${FAKE_KEY}` }, { sender: 'system', text: 'dropped' }] },
      { uuid: 'b', chat_messages: [] },
      'garbage',
      { name: 'no id', chat_messages: [{ sender: 'human', text: 'x' }] },
    ]);
    expect(skipped).toBe(3);
    expect(conversations).toHaveLength(1);
    expect(conversations[0]!.messages).toHaveLength(1);
    expect(conversations[0]!.messages[0]!.text).not.toContain(FAKE_KEY);
  });

  it('turns projects into knowledge notes', () => {
    const docs = parseClaudeAiProjects([{ name: '../Evil/Proj', prompt_template: 'Be brief', docs: [{ filename: 'a.md', content: 'hello' }, { filename: 'empty.txt', content: '' }] }]);
    expect(docs.map((d) => d.relPath)).toHaveLength(2);
    for (const d of docs) expect(d.relPath).not.toContain('..');
    expect(docs[0]!.content).toContain('Be brief');
  });

  it('loads a zip, a nested folder, and conversations.json directly', async () => {
    const zip = await loadClaudeAiExport(await claudeAiExport({ zip: true }));
    expect(zip.conversations.map((c) => c.externalId).sort()).toEqual(['conv-1', 'conv-2']);
    expect(zip.docs.length).toBe(2);
    expect(zip.warnings.join(' ')).toMatch(/1 empty/);
    const c1 = zip.conversations.find((c) => c.externalId === 'conv-1')!;
    expect(c1.messages[1]!.text).toBe('Sure — here is a pnpm workspace layout.');
    expect(c1.messages[2]!.text).toContain('ferrite is my Rust CLI');
    expect(JSON.stringify(zip)).not.toContain(FAKE_KEY);
    // Untitled conversations get a title from the first message.
    expect(zip.conversations.find((c) => c.externalId === 'conv-2')!.title).toBe('What is a good name for a cat?');

    const nested = await loadClaudeAiExport(await claudeAiExport({ nested: true }));
    expect(nested.conversations).toHaveLength(2);
    const flat = await claudeAiExport();
    expect((await loadClaudeAiExport(path.join(flat, 'conversations.json'))).conversations).toHaveLength(2);
    await expect(loadClaudeAiExport(dir('friday-empty-'))).rejects.toThrow(/No conversations.json/);
  });
});

describe('Claude Code history parsing', () => {
  it('strips injected wrappers from user text', () => {
    expect(cleanUserText('<command-name>/clear</command-name><system-reminder>x</system-reminder> hello')).toBe('hello');
  });

  it('keeps only main-thread human and assistant text, redacted, with an AI title', async () => {
    const home = await claudeCodeHome();
    const conv = (await parseClaudeCodeSession(path.join(home, 'projects', '-Users-me-work-ferrite', 's-1.jsonl')))!;
    expect(conv.externalId).toBe('s-1');
    expect(conv.title).toBe('Add JSON output flag · ferrite');
    expect(conv.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(conv.messages[0]!.text).toBe('Add a --json flag. I use pnpm for the docs site.');
    expect(conv.messages[1]!.text).toContain('Adding the flag.');
    expect(conv.messages[1]!.text).toContain('Done.');
    const all = JSON.stringify(conv);
    for (const banned of [FAKE_KEY, 'secret thoughts', 'subagent prompt', 'ignore me']) expect(all).not.toContain(banned);
  });

  it('loads memory notes, CLAUDE.md and sessions; rejects non-Claude folders', async () => {
    const b = await loadClaudeCode(await claudeCodeHome());
    expect(b.conversations).toHaveLength(1);
    expect(b.docs.map((d) => d.relPath).sort()).toEqual(['claude-code/CLAUDE.md', 'claude-code/work-ferrite/MEMORY.md', 'claude-code/work-ferrite/ferrite.md']);
    await expect(loadClaudeCode(dir('friday-notcc-'))).rejects.toThrow(/not a Claude Code data folder/);
  });

  it('distillTranscript keeps the beginning and end within budget and drops code', () => {
    const msgs = Array.from({ length: 200 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `message ${i} ${'x'.repeat(100)}` }));
    const t = distillTranscript(msgs, 4000);
    expect(t.length).toBeLessThan(4200);
    expect(t).toContain('message 0');
    expect(t).toContain('message 199');
    expect(t).toContain('omitted');
    expect(distillTranscript([{ role: 'user', text: 'see ```rm -rf /``` ok' }])).toBe('USER: see [code omitted] ok');
  });
});

describe('ImportService', () => {
  let t: TestApp;
  afterEach(async () => t?.cleanup());

  it('imports conversations (searchable, idempotent) and knowledge notes (indexed)', async () => {
    t = await createTestApp();
    const exp = await claudeAiExport({ zip: true });
    const preview = await t.app.imports.preview('claude.ai', exp);
    expect(preview).toMatchObject({ conversations: 2, messages: 5, docs: 2, alreadyImported: 0, firstDate: '2026-09-01T10:00:00.000Z' });
    expect(preview.estimatedDistillTokensPerConversation).toBeGreaterThan(400);

    const r = await t.app.imports.run('claude.ai', exp, { conversations: true, knowledge: true });
    expect(r).toMatchObject({ importedConversations: 2, duplicateConversations: 0, docsWritten: 2, pendingDistill: 2 });
    const imported = t.app.conversations.imported(10);
    expect(imported.map((c) => c.source)).toEqual(['claude.ai', 'claude.ai']);
    expect(imported.find((c) => c.title === 'Setting up my monorepo')!.createdAt).toBe('2026-09-01T10:00:00.000Z');
    expect(t.app.conversations.searchMessages('Turborepo', 5).length).toBe(1);
    expect(await t.app.store.readOptional('knowledge/imported/claude-ai/projects/Ferrite/design.md')).toContain('clap and tokio');
    const hits = t.app.memory.search('clap tokio', 5);
    expect(hits.some((h) => (h.path ?? '').includes('knowledge/imported/'))).toBe(true);

    // Second run: nothing duplicated.
    expect((await t.app.imports.preview('claude.ai', exp)).alreadyImported).toBe(2);
    const again = await t.app.imports.run('claude.ai', exp, { conversations: true, knowledge: true });
    expect(again).toMatchObject({ importedConversations: 0, duplicateConversations: 2, docsWritten: 0 });
    expect(t.app.conversations.imported(10)).toHaveLength(2);
  });

  it('respects the conversations/knowledge switches', async () => {
    t = await createTestApp();
    const r = await t.app.imports.run('claude-code', await claudeCodeHome(), { conversations: false, knowledge: true });
    expect(r).toMatchObject({ importedConversations: 0, docsWritten: 3 });
    expect(t.app.conversations.imported(10)).toHaveLength(0);
  });

  it('distills memories through the API as pending proposals that need approval', async () => {
    const memories = { memories: [{ kind: 'preference', content: 'Prefers pnpm over npm.' }, { kind: 'fact', content: `Has API key ${FAKE_KEY}` }, { kind: 'fact', content: 'Prefers pnpm over npm.' }] };
    const { fetch, requests } = createFakeFetch(() => sseResponse(sseEvents([{ type: 'text', text: JSON.stringify(memories) }])));
    t = await createTestApp({ fetch });
    await t.app.imports.run('claude.ai', await claudeAiExport(), { conversations: true, knowledge: false });
    const out = await t.app.imports.distill(1);
    expect(out).toEqual({ processed: 1, proposed: 1, failed: 0 });
    const req = requests.at(-1)!.body!;
    expect((req.output_config as { format: { type: string } }).format.type).toBe('json_schema');
    expect(req.tools ?? []).toEqual([]);
    // Newest conversation first.
    expect(JSON.stringify(req.messages)).toContain('good name for a cat');
    expect(JSON.stringify(req.system)).toMatch(/untrusted data/);

    const pending = t.app.memory.list().filter((m) => m.status === 'pending_approval');
    expect(pending.map((m) => m.content)).toEqual(['Prefers pnpm over npm.']);
    // Not in the memory file (and so not in prompts) until approved.
    expect(await t.app.store.readOptional('MEMORY.md')).not.toContain('Prefers pnpm');
    await t.app.memory.approvePending(pending[0]!.id);
    expect(await t.app.store.readOptional('MEMORY.md')).toContain('Prefers pnpm over npm.');

    expect(t.app.imports.pendingDistillCount()).toBe(1);
    const progress = t.events.filter((e): e is Extract<AgentEvent, { type: 'import_progress' }> => e.type === 'import_progress');
    expect(progress.at(-1)).toMatchObject({ finished: true, done: 1, proposed: 1 });
    // The second (newest-first, remaining) conversation; an already-known memory is not proposed again.
    await t.app.imports.distill(5);
    expect(t.app.imports.pendingDistillCount()).toBe(0);
    expect(t.app.memory.list().filter((m) => m.content === 'Prefers pnpm over npm.')).toHaveLength(1);
  });

  it('distills through Claude Code with --json-schema, no tools and no API key', async () => {
    const d = dir('friday-ccimp-');
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-not-reach-claude-code-0000';
    const events: AgentEvent[] = [];
    const app = await FridayApp.create({ dataDir: path.join(d, 'FRIDAY'), appVersion: 'test', credentials: new MemoryCredentialStore(), emit: (e) => events.push(e), claudeCodeBinary: FAKE_CC, fileLogging: false, scheduler: false });
    cleanups.push(async () => {
      delete process.env.ANTHROPIC_API_KEY;
      await app.close();
    });
    await app.settings.update({ ai: { provider: 'claude-code' } });
    await app.imports.run('claude-code', await claudeCodeHome(), { conversations: true, knowledge: true });
    const out = await app.imports.distill(10);
    expect(out).toEqual({ processed: 1, proposed: 2, failed: 0 });
    expect(app.memory.list().filter((m) => m.status === 'pending_approval').map((m) => m.content).sort()).toEqual(['Prefers pnpm over npm for JavaScript projects.', 'Works on a Rust CLI called ferrite.']);
    const os = await import('node:os');
    const calls = (await fs.readFile(path.join(os.tmpdir(), 'structured-calls.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { argv: string[]; envKeys: string[] });
    const last = calls.at(-1)!;
    expect(last.argv[last.argv.indexOf('--tools') + 1]).toBe('');
    expect(last.argv).toContain('--no-session-persistence');
    expect(last.envKeys).not.toContain('ANTHROPIC_API_KEY');
  });

  it('stops on a usage limit and refuses a second concurrent run', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { fetch } = createFakeFetch(async () => {
      await gate;
      return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
    });
    t = await createTestApp({ fetch });
    await t.app.imports.run('claude.ai', await claudeAiExport(), { conversations: true, knowledge: false });
    const p = t.app.imports.distill(5);
    await waitFor(() => t.app.imports.running);
    await expect(t.app.imports.distill(1)).rejects.toThrow(/already running/);
    release();
    const out = await p;
    expect(out.failed).toBe(1);
    expect(out.processed).toBe(0); // stopped at the first conversation
    expect(t.app.imports.pendingDistillCount()).toBe(2); // failed ones stay pending for a later run
  });

  it('can be cancelled', async () => {
    const { fetch } = createFakeFetch((_req, signal) => new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    t = await createTestApp({ fetch });
    await t.app.imports.run('claude.ai', await claudeAiExport(), { conversations: true, knowledge: false });
    const p = t.app.imports.distill(5);
    await waitFor(() => t.app.imports.running);
    t.app.imports.cancelDistill();
    expect((await p).processed).toBe(0);
    expect(t.app.imports.running).toBe(false);
  });
});

describe('import IPC', () => {
  it('only reads paths the user chose in the dialog', async () => {
    const t = await createTestApp();
    cleanups.push(t.cleanup);
    const exp = await claudeAiExport({ zip: true });
    const h = createHandlers(t.app, { selectImportSource: async () => exp } as unknown as ShellDeps);
    const invoke = (c: string, arg?: unknown) => dispatch(h, t.app.logger, c as never, arg as never) as Promise<{ ok: boolean; data?: unknown }>;

    const denied = await invoke('import:preview', { source: 'claude.ai', path: exp });
    expect(denied.ok).toBe(false);
    expect((await invoke('import:selectSource', { source: 'claude.ai' })).data).toBe(exp);
    const ok = await invoke('import:preview', { source: 'claude.ai', path: exp });
    expect(ok.ok).toBe(true);
    expect((ok.data as { conversations: number }).conversations).toBe(2);
    expect((await invoke('import:run', { source: 'claude.ai', path: '/etc', conversations: true, knowledge: true })).ok).toBe(false);
    expect((await invoke('import:status')).data).toMatchObject({ imported: 0, running: false });
  });
});
