import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/shared/types';
import { speechText, parseVoices, VoiceService } from '../src/main/jarvis/voice';
import { parsePmset, parseVmStat, VitalsService } from '../src/main/jarvis/vitals';
import { greeting, parseGitStatus } from '../src/main/jarvis/briefing';
import { nextOccurrence } from '../src/main/jarvis/scheduler';
import { runProcess } from '../src/main/tools/processRunner';
import { approveAll, createTestApp, denyAll, toolContext, waitFor, type TestApp } from './helpers/app';
import { scriptedMessages, sseEvents, sseResponse } from './helpers/fakeAnthropic';

const SAY_LOG = path.join(os.tmpdir(), 'friday-fake-say.jsonl');
const FAKE_SAY = path.join(__dirname, 'helpers', 'fake-say.cjs');
const sayCalls = () => (existsSync(SAY_LOG) ? readFileSync(SAY_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; text: string }) : []);

let t: TestApp | null = null;
beforeEach(() => rmSync(SAY_LOG, { force: true }));
afterEach(async () => {
  await t?.cleanup();
  t = null;
});

describe('voice', () => {
  it('turns Markdown into speakable text', () => {
    const md = '## Result\n\nThe build **passed**. See [the log](https://ci.example.com/run/1).\n\n```ts\nconst x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- Run `npm test` again';
    expect(speechText(md)).toBe('Result The build passed. See the log. (I put the code on screen.) Run npm test again');
    const long = 'This is a sentence. '.repeat(60);
    const spoken = speechText(long, 200);
    expect(spoken.length).toBeLessThan(260);
    expect(spoken.endsWith('The rest is on screen.')).toBe(true);
  });

  it('parses macOS voices with English first', async () => {
    expect(parseVoices('Samantha            en_US    # Hello\nAmélie              fr_CA    # Bonjour')).toEqual([
      { name: 'Samantha', locale: 'en_US' },
      { name: 'Amélie', locale: 'fr_CA' },
    ]);
    const v = new VoiceService(() => undefined, FAKE_SAY);
    if (process.platform === 'darwin') expect((await v.voices()).map((x) => x.name)).toEqual(['Samantha', 'Daniel', 'Amélie']);
  });

  it('speaks through stdin (never the shell) and reports speaking state', async () => {
    const states: boolean[] = [];
    const v = new VoiceService((s) => states.push(s), FAKE_SAY);
    if (!v.available) return;
    expect(v.speak('Hello; rm -rf / $(whoami)', { voice: 'Daniel', rate: 210 })).toBe(true);
    await waitFor(() => states.includes(false) && states);
    expect(states).toEqual([true, false]);
    expect(sayCalls()).toEqual([{ args: ['-v', 'Daniel', '-r', '210'], text: 'Hello; rm -rf / $(whoami)' }]);
  });

  it('auto-speaks finished replies only when voice is enabled', async () => {
    if (process.platform !== 'darwin') return;
    const fake = scriptedMessages([() => sseResponse(sseEvents([{ type: 'text', text: 'First reply.' }])), () => sseResponse(sseEvents([{ type: 'text', text: 'Second **reply**.' }]))]);
    t = await createTestApp({ fetch: fake.fetch });
    const c = t.app.conversations.create('x');
    await t.app.engine.send({ conversationId: c.id, text: 'one' }).done;
    await new Promise((r) => setTimeout(r, 200));
    expect(sayCalls()).toHaveLength(0);
    await t.app.settings.update({ experience: { voice: { enabled: true, voice: 'Samantha', rate: 180 } } });
    await t.app.engine.send({ conversationId: c.id, text: 'two' }).done;
    await waitFor(() => sayCalls().length === 1);
    expect(sayCalls()[0]).toEqual({ args: ['-v', 'Samantha', '-r', '180'], text: 'Second reply.' });
    expect(t.events.some((e) => e.type === 'voice' && e.speaking)).toBe(true);
  });
});

describe('system vitals', () => {
  it('parses pmset and vm_stat output', () => {
    expect(parsePmset("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)	64%; discharging; 3:12 remaining present: true")).toEqual({ percent: 64, charging: false });
    expect(parsePmset("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)	100%; charged; 0:00 remaining")).toEqual({ percent: 100, charging: true });
    expect(parsePmset('Now drawing from AC Power')).toBeNull();
    const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 1000.\nPages active: 100000.\nPages wired down: 50000.\nPages occupied by compressor: 25000.\n';
    expect(parseVmStat(vm, 16 * 1024 ** 3)).toBe(175000 * 16384);
  });

  it('samples real metrics within sane bounds', async () => {
    const v = new VitalsService(() => os.homedir());
    await v.sample();
    await new Promise((r) => setTimeout(r, 150));
    const s = await v.sample();
    expect(s.cpuPercent).toBeGreaterThanOrEqual(0);
    expect(s.cpuPercent).toBeLessThanOrEqual(100);
    expect(s.memory.usedBytes).toBeGreaterThan(0);
    expect(s.memory.usedBytes).toBeLessThanOrEqual(s.memory.totalBytes);
    expect(s.disk!.freeBytes).toBeLessThanOrEqual(s.disk!.totalBytes);
    expect(s.uptimeSeconds).toBeGreaterThan(0);
  });
});

describe('routines', () => {
  it('computes next occurrences, skipping weekends and missed runs', () => {
    const fri = new Date(2026, 10, 20, 9, 0); // Friday 20 Nov 2026 09:00
    expect(nextOccurrence(fri, 'weekdays', fri)!.getDay()).toBe(1); // Monday
    expect(nextOccurrence(fri, 'daily', new Date(2026, 10, 23, 12, 0))).toEqual(new Date(2026, 10, 24, 9, 0));
    expect(nextOccurrence(fri, 'hourly', fri)).toEqual(new Date(2026, 10, 20, 10, 0));
    expect(nextOccurrence(fri, 'none', fri)).toBeNull();
  });

  it('fires reminders with a notification and retires one-shot schedules', async () => {
    const notes: string[] = [];
    t = await createTestApp({ notify: (title, body) => notes.push(`${title}|${body}`) });
    const now = new Date();
    const r = t.app.scheduler.create({ kind: 'reminder', title: 'Push the release branch', at: new Date(now.getTime() + 60_000).toISOString(), repeat: 'none' }, now);
    expect(await t.app.scheduler.tick(now)).toBe(0);
    expect(await t.app.scheduler.tick(new Date(now.getTime() + 61_000))).toBe(1);
    expect(notes).toEqual(['Reminder — FRIDAY|Push the release branch']);
    expect(t.events.find((e): e is Extract<AgentEvent, { type: 'reminder' }> => e.type === 'reminder')).toMatchObject({ missed: false });
    const after = t.app.scheduler.get(r.id);
    expect(after.enabled).toBe(false);
    expect(after.lastStatus).toBe('fired');
  });

  it('fires a missed repeating reminder once, late, and moves to the next occurrence', async () => {
    t = await createTestApp();
    const created = new Date(2026, 10, 1, 8, 0);
    const r = t.app.scheduler.create({ kind: 'reminder', title: 'Stand-up', at: new Date(2026, 10, 1, 9, 0).toISOString(), repeat: 'daily' }, created);
    const later = new Date(2026, 10, 4, 15, 0); // FRIDAY was closed for three days
    expect(await t.app.scheduler.tick(later)).toBe(1);
    const s = t.app.scheduler.get(r.id);
    expect(s.lastStatus).toBe('fired (late)');
    expect(new Date(s.nextRunAt)).toEqual(new Date(2026, 10, 5, 9, 0));
    expect(s.enabled).toBe(true);
  });

  it('runs a scheduled request through the agent in its own conversation', async () => {
    const fake = scriptedMessages([() => sseResponse(sseEvents([{ type: 'text', text: 'All repositories are clean.' }]))]);
    t = await createTestApp({ fetch: fake.fetch });
    const now = new Date();
    t.app.scheduler.create({ kind: 'prompt', title: 'Morning repo check', prompt: 'Check my repositories', at: new Date(now.getTime() + 1000).toISOString(), repeat: 'weekdays' }, now);
    await t.app.scheduler.tick(new Date(now.getTime() + 2000));
    const conv = await waitFor(() => t!.app.conversations.list().find((c) => c.title === '⏰ Morning repo check'));
    await waitFor(() => t!.app.conversations.messages(conv.id).length === 2);
    expect(t.app.conversations.messages(conv.id)[1]!.text).toBe('All repositories are clean.');
  });

  it('lets the agent set reminders freely but requires approval for scheduled requests', async () => {
    t = await createTestApp();
    const ctx = toolContext(t.app);
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const r1 = await t.app.registry.execute('schedule_routine', { kind: 'reminder', title: 'Stretch', at }, ctx, denyAll);
    expect(r1.isError).toBe(false);
    const r2 = await t.app.registry.execute('schedule_routine', { kind: 'prompt', title: 'Nightly build', at, repeat: 'daily', prompt: 'Run the build' }, ctx, denyAll);
    expect(r2.activity.status).toBe('denied');
    expect(t.app.scheduler.list().map((s) => s.title)).toEqual(['Stretch']);
    const r3 = await t.app.registry.execute('schedule_routine', { kind: 'prompt', title: 'Nightly build', at, repeat: 'daily', prompt: 'Run the build' }, ctx, approveAll);
    expect(r3.isError).toBe(false);
    const listed = await t.app.registry.execute('list_routines', {}, ctx, denyAll);
    expect(listed.content).toMatch(/Nightly build/);
    const bad = await t.app.registry.execute('schedule_routine', { kind: 'reminder', title: 'Coffee', at: 'tomorrow-ish' }, ctx, approveAll);
    expect(bad.content).toMatch(/not a valid ISO date-time/);
  });
});

describe('briefing', () => {
  it('greets by time of day and parses git status', () => {
    expect(greeting(new Date(2026, 0, 1, 8), '')).toBe('Good morning.');
    expect(greeting(new Date(2026, 0, 1, 19), 'Milind')).toBe('Good evening, Milind.');
    expect(greeting(new Date(2026, 0, 1, 2), '')).toBe('Working late.');
    expect(parseGitStatus('## main...origin/main [ahead 2, behind 1]\n M a.ts\n?? b.ts\n')).toEqual({ branch: 'main', changed: 2, ahead: 2, behind: 1 });
  });

  it('reports what needs attention from real local state, without model calls', async () => {
    t = await createTestApp({ apiKey: null });
    await t.app.settings.update({ experience: { addressAs: 'boss' } });
    const repo = path.join(t.dir, 'repo');
    mkdirSync(repo);
    await runProcess('git', ['init', '-q'], { cwd: repo, timeoutMs: 10_000 });
    writeFileSync(path.join(repo, 'wip.ts'), 'export {}');
    await t.app.projects.addExisting(repo);
    const task = t.app.tasks.create({ title: 'Upgrade Gradle', description: '', conversationId: null, projectId: null });
    t.app.tasks.createApproval({ taskId: task.id, conversationId: null, tool: 'run_command', summary: '$ ./gradlew wrapper', reason: 'r', risk: 'high', input: {} });
    await t.app.store.appendDaily('Follow-up: ask the iOS team about the crash');

    const b = await t.app.briefing();
    expect(b.greeting).toMatch(/, boss\.$/);
    const titles = b.items.map((i) => `${i.tone}:${i.title}`);
    expect(titles[0]).toMatch(/^alert:/);
    expect(titles).toContain('alert:1 action waiting for your approval');
    expect(titles).toContain('alert:No Claude connection configured');
    expect(titles).toContain('attention:repo: 1 uncommitted change');
    expect(titles).toContain('info:Automatic backups are off');
    expect(titles.some((x) => x.startsWith('info:1 follow-up'))).toBe(true);
    expect(b.summary).toBe('2 items need your attention.');
  });
});

describe('IPC for the new features', () => {
  it('validates routine and voice requests', async () => {
    const { createHandlers } = await import('../src/main/ipc/handlers');
    const { dispatch } = await import('../src/main/ipc/dispatch');
    t = await createTestApp();
    const h = createHandlers(t.app, { selectDirectory: async () => null } as never);
    expect((await dispatch(h, t.app.logger, 'routines:create', { kind: 'alarm', title: 'x', at: 'now', repeat: 'none' })).ok).toBe(false);
    expect((await dispatch(h, t.app.logger, 'voice:speak', { text: '' })).ok).toBe(false);
    expect((await dispatch(h, t.app.logger, 'settings:update', { experience: { quickAskShortcut: 'Alt+Space; rm -rf' } })).ok).toBe(false);
    const ok = await dispatch(h, t.app.logger, 'routines:create', { kind: 'reminder', title: 'Tea', at: new Date(Date.now() + 600_000).toISOString(), repeat: 'none' });
    expect(ok.ok).toBe(true);
    const vitals = await dispatch(h, t.app.logger, 'system:vitals', undefined);
    expect(vitals.ok && (vitals.data as { cpuPercent: number }).cpuPercent).toBeGreaterThanOrEqual(0);
  });
});
