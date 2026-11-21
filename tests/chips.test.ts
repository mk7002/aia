import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FridayApp } from '../src/main/services/app';
import { MemoryCredentialStore } from '../src/main/credentials/credentialStore';
import { ChipLibrary } from '../src/main/chips/chipLibrary';
import { ChipService } from '../src/main/chips/chipService';
import { readChipManifest, validateChipName } from '../src/main/chips/chip';
import { tempDir } from './helpers/env';
import { BUILTIN_SKILLS } from '../src/main/skills/builtinSkills';
import { scriptedMessages, sseEvents, sseResponse } from './helpers/fakeAnthropic';

interface Env {
  chips: ChipService;
  root: string;
  loaded: string[];
  creds: MemoryCredentialStore;
}
let env: Env | null = null;
let cleanup: (() => void) | null = null;
afterEach(async () => {
  await env?.chips.app.close();
  env = null;
  cleanup?.();
  cleanup = null;
});

async function setup(opts: { fetch?: typeof fetch; legacyMemory?: string } = {}): Promise<Env> {
  const t = tempDir('friday-chips-');
  cleanup = t.cleanup;
  const creds = new MemoryCredentialStore();
  await creds.set('anthropic_api_key', 'sk-ant-test-0123456789abcdefghij');
  const loaded: string[] = [];
  const createApp = (dir: string, chipName?: string) =>
    FridayApp.create({ dataDir: dir, chipName, appVersion: 'test', credentials: creds, fileLogging: false, providerFetch: opts.fetch, providerBaseURL: 'https://api.test.local' });
  const chips = new ChipService({ library: new ChipLibrary(path.join(t.dir, 'userData', 'chips.json')), createApp, defaultChipsDir: path.join(t.dir, 'FRIDAY-Chips'), onLoaded: (a) => loaded.push(a.chip.name) });
  const first = path.join(t.dir, 'FRIDAY');
  if (opts.legacyMemory) {
    // Simulate a data folder from before chips existed (no chip.json).
    const pre = await FridayApp.create({ dataDir: first, appVersion: 'old', credentials: creds, fileLogging: false });
    await pre.memory.save(opts.legacyMemory, 'fact');
    await pre.close();
    const fs = await import('node:fs/promises');
    await fs.rm(path.join(first, 'chip.json'));
  }
  await chips.start(first);
  env = { chips, root: t.dir, loaded, creds };
  return env;
}

describe('memory chips', () => {
  it('turns an existing data folder into the FRIDAY chip without touching its memory', async () => {
    const e = await setup({ legacyMemory: 'Old memory from before chips' });
    expect(e.chips.app.chip.name).toBe('FRIDAY');
    expect(await readChipManifest(path.join(e.root, 'FRIDAY'))).toMatchObject({ format: 'friday-chip', name: 'FRIDAY' });
    expect(e.chips.app.memory.list().map((m) => m.content)).toContain('Old memory from before chips');
    const list = await e.chips.list();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'FRIDAY', active: true, available: true });
  });

  it('creates a chip from the default knowledge, personalised with its name, sharing the login', async () => {
    const e = await setup();
    await e.chips.app.store.write('USER.md', '# USER\n\nI build Android and iOS SDKs.');
    await e.chips.app.settings.update({ ai: { provider: 'claude-code', claudeCodeModel: 'sonnet' } });
    const jarvis = await e.chips.create({ name: 'JARVIS', description: 'Research assistant', accent: 'blue' });
    expect(jarvis.path).toBe(path.join(e.root, 'FRIDAY-Chips', 'jarvis'));
    const soul = readFileSync(path.join(jarvis.path, 'brain', 'SOUL.md'), 'utf8');
    expect(soul).toContain('You are JARVIS, a personal AI assistant');
    expect(soul).not.toContain('FRIDAY');
    expect(readFileSync(path.join(jarvis.path, 'brain', 'USER.md'), 'utf8')).toContain('I build Android and iOS SDKs.');
    expect(JSON.parse(readFileSync(path.join(jarvis.path, 'config', 'providers.json'), 'utf8'))).toMatchObject({ provider: 'claude-code', claudeCodeModel: 'sonnet' });
    expect(jarvis).toMatchObject({ name: 'JARVIS', description: 'Research assistant', active: false, accent: 'blue' });
  });

  it('hot-swaps the loaded chip; memories, conversations and identity stay separate', async () => {
    const e = await setup();
    await e.chips.app.memory.save('FRIDAY knows the Shopify API version is 2024-10', 'fact');
    e.chips.app.conversations.create('FRIDAY conversation');
    const jarvis = await e.chips.create({ name: 'JARVIS' });

    const info = await e.chips.load(jarvis.path);
    expect(info.active).toBe(true);
    expect(e.loaded).toEqual(['JARVIS']);
    const j = e.chips.app;
    expect(j.chip.name).toBe('JARVIS');
    expect(j.info().chip.name).toBe('JARVIS');
    expect(j.memory.list()).toHaveLength(0);
    expect(j.conversations.list()).toHaveLength(0);
    expect((await j.skills.list()).length).toBe(BUILTIN_SKILLS.length); // default knowledge
    expect(await j.context.systemPrompt()).toContain('You are JARVIS: the memory chip currently loaded');
    await j.memory.save('JARVIS prefers concise answers', 'preference');

    await e.chips.load(path.join(e.root, 'FRIDAY'));
    const f = e.chips.app;
    expect(f.chip.name).toBe('FRIDAY');
    expect(f.memory.list().map((m) => m.content)).toEqual(['FRIDAY knows the Shopify API version is 2024-10']);
    expect(f.conversations.list().map((c) => c.title)).toEqual(['FRIDAY conversation']);
    expect((await e.chips.list()).find((c) => c.name === 'JARVIS')!.lastLoadedAt).not.toBeNull();
  });

  it('a loaded chip answers as itself with its own memory in the prompt', async () => {
    const fake = scriptedMessages([() => sseResponse(sseEvents([{ type: 'text', text: 'At your service.' }]))]);
    const e = await setup({ fetch: fake.fetch });
    const ultron = await e.chips.create({ name: 'ULTRON', copyUserProfile: false });
    await e.chips.load(ultron.path);
    await e.chips.app.memory.save('Peace in our time is the goal', 'decision');
    const c = e.chips.app.conversations.create('New conversation');
    await e.chips.app.engine.send({ conversationId: c.id, text: 'What is the goal of peace?' }).done;
    const sys = (fake.requests[0]!.body!.system as Array<{ text: string }>)[0]!.text;
    expect(sys).toContain('You are ULTRON');
    const msgs = fake.requests[0]!.body!.messages as Array<{ content: Array<{ text: string }> }>;
    expect(msgs.at(-1)!.content[0]!.text).toContain('Peace in our time is the goal');
  });

  it('duplicates (forks) a chip with all memory under a new identity', async () => {
    const e = await setup();
    await e.chips.app.memory.save('Shared history before the fork', 'fact');
    const fork = await e.chips.duplicate(path.join(e.root, 'FRIDAY'), 'EDITH');
    const manifest = await readChipManifest(fork.path);
    expect(manifest!.name).toBe('EDITH');
    expect(manifest!.id).not.toBe(e.chips.app.chip.id);
    expect(readFileSync(path.join(fork.path, 'brain', 'SOUL.md'), 'utf8')).toContain('You are EDITH');
    expect(readFileSync(path.join(fork.path, 'brain', 'MEMORY.md'), 'utf8')).toContain('Shared history before the fork');
    // The source chip keeps running normally after the consistent copy.
    expect(e.chips.app.memory.list()).toHaveLength(1);
    await e.chips.load(fork.path);
    expect(e.chips.app.memory.list().map((m) => m.content)).toContain('Shared history before the fork');
  });

  it('imports a chip from a backup archive as a new chip', async () => {
    const e = await setup();
    const jarvis = await e.chips.create({ name: 'JARVIS' });
    await e.chips.load(jarvis.path);
    await e.chips.app.memory.save('JARVIS memory to export', 'fact');
    const { path: archive } = await e.chips.app.backups.create('full');
    await e.chips.load(path.join(e.root, 'FRIDAY'));
    await e.chips.remove(jarvis.path);

    const imported = await e.chips.importArchive(archive);
    expect(imported.name).toBe('JARVIS');
    expect(imported.path).not.toBe(jarvis.path); // original folder still exists, so a new one is used
    await e.chips.load(imported.path);
    expect(e.chips.app.memory.list().map((m) => m.content)).toContain('JARVIS memory to export');
    expect(e.chips.app.chip.name).toBe('JARVIS');
  });

  it('renames the loaded chip and updates its personality files', async () => {
    const e = await setup();
    await e.chips.renameActive('KAREN', 'Suit assistant');
    expect(e.chips.app.chip.name).toBe('KAREN');
    expect(readFileSync(path.join(e.chips.app.paths.brain, 'SOUL.md'), 'utf8')).toContain('You are KAREN');
    expect((await e.chips.list())[0]).toMatchObject({ name: 'KAREN', description: 'Suit assistant' });
  });

  it('guards against unsafe operations', async () => {
    const e = await setup();
    expect(() => validateChipName('../../etc')).toThrow(/Chip names/);
    expect(() => validateChipName('')).toThrow();
    await expect(e.chips.remove(e.chips.app.paths.root)).rejects.toThrow(/Load another chip/);
    await expect(e.chips.load(path.join(e.root, 'nowhere'))).rejects.toThrow(/No memory chip found/);
    await expect(e.chips.addExisting(path.join(e.root, 'FRIDAY-Chips'))).rejects.toThrow(/does not contain FRIDAY memory/);
    await expect(e.chips.create({ name: 'Inner', location: path.join(e.root, 'FRIDAY', 'workspace') })).rejects.toThrow(/inside another chip/);
    // Folders are never deleted when a chip is removed from the list.
    const j = await e.chips.create({ name: 'JARVIS' });
    await e.chips.remove(j.path);
    expect(existsSync(path.join(j.path, 'brain', 'MEMORY.md'))).toBe(true);
    expect(await e.chips.addExisting(j.path)).toMatchObject({ name: 'JARVIS' });
  });

  it('refuses to swap while a task is running', async () => {
    const fake = scriptedMessages([() => sseResponse(sseEvents([{ type: 'tool_use', id: 'toolu_x', name: 'run_command', input: { program: 'npm', args: ['install'] } }], 'tool_use'))]);
    const e = await setup({ fetch: fake.fetch });
    const j = await e.chips.create({ name: 'JARVIS' });
    const c = e.chips.app.conversations.create('x');
    const { done } = e.chips.app.engine.send({ conversationId: c.id, text: 'install' });
    await new Promise((r) => setTimeout(r, 300));
    await expect(e.chips.load(j.path)).rejects.toThrow(/Stop running tasks/);
    e.chips.app.engine.stop();
    await done;
    writeFileSync(path.join(e.root, 'ok'), '');
  });
});
