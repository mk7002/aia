import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EngineeringService } from '../src/main/engineering/engineeringService';
import { ownsPath, parseFindings, planBatch } from '../src/main/agent/subagents';
import { commandPrefix, personalizeEngineering, skillCommand, skillDisplayName, skillIdForCommand } from '../src/shared/engineering';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { ENGINEERING_SKILLS, parseSkillCommands, PRINCIPLES_SKILL_ID } from '../src/main/skills/engineeringSkills';
import type { AgentEvent } from '../src/shared/types';
import { createTestApp, toolContext, waitFor, type TestApp } from './helpers/app';
import { createFakeFetch, errorResponse, scriptedMessages, sseEvents, sseResponse } from './helpers/fakeAnthropic';

let t: TestApp;
afterEach(async () => {
  await t?.cleanup();
});

const text = (s: string) => () => sseResponse(sseEvents([{ type: 'text', text: s }]));
const promptOf = (body: unknown) => JSON.stringify((body as { messages: unknown[] }).messages.at(-1));

const COMMANDS = ['friday-mode', 'friday-architect', 'friday-investigate', 'friday-swarm', 'friday-review', 'friday-verify', 'friday-refactor', 'friday-security', 'friday-blast-radius', 'friday-why', 'friday-reflect', 'friday-parity'];

describe('Engineering Mode — skills and commands', () => {
  it('installs every /friday-* skill with purpose, inputs, workflow, output and verification', async () => {
    t = await createTestApp();
    const all = await t.app.skills.list();
    for (const id of [...COMMANDS, PRINCIPLES_SKILL_ID]) {
      const s = all.find((x) => x.id === id);
      expect(s, id).toBeDefined();
      expect(s!.enabled, id).toBe(true);
      expect(s!.builtIn, id).toBe(true);
    }
    for (const { id } of ENGINEERING_SKILLS.filter((s) => s.id !== PRINCIPLES_SKILL_ID)) {
      const body = (await t.app.skills.get(id)).body;
      for (const h of ['## Purpose', '## Input requirements', '## Execution workflow', '## Expected output', '## Verification criteria']) expect(body, `${id} ${h}`).toContain(h);
    }
    const principles = (await t.app.skills.get(PRINCIPLES_SKILL_ID)).body;
    for (const rule of ['Think before coding', 'Understand the existing code', 'Prefer simple solutions', 'minimal, targeted changes', 'unrelated files', 'Never assume a fix works', 'conventions', 'edge cases', 'architectural decisions', 'Never claim success without evidence']) expect(principles).toContain(rule);
  });

  it('recognises leading /skill commands only for enabled skills', () => {
    const enabled = new Set(['friday-mode', 'friday-verify', 'translate-text']);
    expect(parseSkillCommands('/friday-mode fix the login crash', enabled)).toEqual(['friday-mode']);
    expect(parseSkillCommands('  /friday-mode /friday-verify run it', enabled)).toEqual(['friday-mode', 'friday-verify']);
    expect(parseSkillCommands('/friday-verify', enabled)).toEqual(['friday-verify']);
    expect(parseSkillCommands('please /friday-mode do it', enabled)).toEqual([]); // not at the start
    expect(parseSkillCommands('/unknown-skill hi', enabled)).toEqual([]);
    expect(parseSkillCommands('/friday-modex hi', enabled)).toEqual([]);
    expect(parseSkillCommands('/usr/bin/env is a path', enabled)).toEqual([]);
  });

  it('/friday-mode attaches the skill and always loads the engineering principles', async () => {
    const fake = scriptedMessages([text('Workflow: bug-fix.'), text('Here is your email.')]);
    t = await createTestApp({ fetch: fake.fetch });
    const c = t.app.conversations.create('c', null);
    await t.app.engine.send({ conversationId: c.id, text: '/friday-mode the login screen crashes on empty password' }).done;
    const prompt = promptOf(fake.requests[0]!.body);
    expect(prompt).toContain('ENGINEERING MODE is on (/friday-mode)');
    expect(prompt).toContain('Think before coding');
    expect(prompt).toContain('# Skill: FRIDAY Engineering Mode');
    expect(prompt).toContain('engineering_stage');
    const user = t.app.conversations.messages(c.id)[0]!;
    expect(user.skills).toEqual([{ id: 'friday-mode', name: 'FRIDAY Engineering Mode' }]);
    expect(user.text).toBe('/friday-mode the login screen crashes on empty password');

    // A non-engineering skill does not switch Engineering Mode on.
    const c2 = t.app.conversations.create('c2', null);
    await t.app.engine.send({ conversationId: c2.id, text: '/draft-email ask for Friday off' }).done;
    const p2 = promptOf(fake.requests[1]!.body);
    expect(p2).toContain('# Skill: Draft an Email');
    expect(p2).not.toContain('ENGINEERING MODE');
    expect(p2).not.toContain('Think before coding');
  });

  it('loading an engineering skill mid-task brings the principles along; editing the principles changes what loads', async () => {
    t = await createTestApp();
    const ctx = toolContext(t.app);
    const r = await t.app.registry.execute('load_skill', { id: 'friday-review' }, ctx, async () => true);
    expect(r.content).toContain('# Skill: FRIDAY Review');
    expect(r.content).toContain('Engineering principles (always apply)');
    const plain = await t.app.registry.execute('load_skill', { id: 'translate-text' }, ctx, async () => true);
    expect(plain.content).not.toContain('Engineering principles');

    await t.app.skills.save(PRINCIPLES_SKILL_ID, '---\nname: FRIDAY Engineering Principles\ndescription: My rules\n---\n\n# Engineering principles\n11. Always write the changelog.\n');
    const again = await t.app.registry.execute('load_skill', { id: 'friday-review' }, ctx, async () => true);
    expect(again.content).toContain('Always write the changelog');
  });
});

describe('Engineering Mode — sessions, checkpoints and rollback', () => {
  let seq = 0;
  const tool = (name: string, input: unknown) => () => sseResponse(sseEvents([{ type: 'tool_use', id: `toolu_e${++seq}`, name, input }], 'tool_use'));

  async function project(app: TestApp['app']) {
    const dir = path.join(app.workspaceDir(), 'calc');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'calc', private: true, scripts: { test: 'node test.js' } }));
    writeFileSync(path.join(dir, 'calc.js'), 'exports.add = (a, b) => a - b;\n');
    writeFileSync(path.join(dir, 'test.js'), "const { add } = require('./calc');\nif (add(2, 2) !== 4) { console.error('add is wrong'); process.exit(1); }\nconsole.log('1 passed');\n");
    return dir;
  }

  it('records workflow and stages, keeps originals, derives verification from real runs, and rolls back', async () => {
    let dir = '';
    const fake = scriptedMessages([
      () => tool('engineering_stage', { stage: 'workflow', workflow: 'bug-fix', note: 'add() subtracts' })(),
      () => tool('run_command', { program: 'npm', args: ['test'], cwd: dir })(),
      () => tool('edit_file', { path: path.join(dir, 'calc.js'), edits: [{ oldText: 'a - b', newText: 'a + b' }] })(),
      () => tool('write_file', { path: path.join(dir, 'CHANGELOG.md'), content: '- Fix add()\n' })(),
      () => tool('engineering_stage', { stage: 'verify' })(),
      () => tool('run_command', { program: 'npm', args: ['test'], cwd: dir })(),
      text('Fixed add(). Verified: npm test exits 0.'),
    ]);
    t = await createTestApp({ fetch: fake.fetch });
    dir = await project(t.app);
    const c = t.app.conversations.create('c', null);
    await t.app.engine.send({ conversationId: c.id, text: '/friday-mode add(2,2) returns 0, fix it' }).done;

    const [s] = t.app.engineering.list();
    expect(s).toBeDefined();
    expect(s!.workflow).toBe('bug-fix');
    expect(s!.status).toBe('completed');
    expect(s!.stages.map((x) => x.stage)).toEqual(['understand', 'workflow', 'verify']);
    expect(s!.snapshots.map((x) => [path.basename(x.path), x.existed, !!x.snapshotFile])).toEqual([
      ['calc.js', true, true],
      ['CHANGELOG.md', false, false],
    ]);

    const d = t.app.engineering.detail(s!.id);
    expect(d.verification.map((v) => [v.command, v.status, v.exitCode])).toEqual([
      ['npm test', 'failed', 1], // reproduced the bug
      ['npm test', 'verified', 0], // fixed
    ]);
    const task = t.app.tasks.get(s!.taskId);
    expect(task.finalReport).toContain('### Engineering');
    expect(task.finalReport).toContain('Workflow: **bug-fix**');
    expect(task.finalReport).toContain('❌ Failed: `npm test` (exit 1)');
    expect(task.finalReport).toContain('✅ Verified: `npm test` (exit 0)');
    expect(task.finalReport).toContain('can be rolled back');

    // Roll back: the original comes back, the created file goes to FRIDAY's trash (not deleted).
    const r = await t.app.engineering.rollback(s!.id);
    expect(readFileSync(path.join(dir, 'calc.js'), 'utf8')).toBe('exports.add = (a, b) => a - b;\n');
    expect(existsSync(path.join(dir, 'CHANGELOG.md'))).toBe(false);
    expect(r.restored).toEqual([path.join(realpathSync(dir), 'calc.js')]);
    expect(r.removed).toHaveLength(1);
    expect(readFileSync(r.removed[0]!.trashedTo, 'utf8')).toBe('- Fix add()\n');
    expect(t.app.tasks.fileChanges(s!.taskId).some((f) => f.detail === 'rolled back to the original')).toBe(true);
    // A second rollback has nothing left to do.
    expect(await t.app.engineering.rollback(s!.id)).toEqual({ restored: [], removed: [], skipped: [] });
  });

  it('ordinary tasks are not engineering sessions and keep no copies', async () => {
    const fake = scriptedMessages([() => tool('write_file', { path: path.join(t.app.workspaceDir(), 'note.txt'), content: 'hi' })(), text('done')]);
    t = await createTestApp({ fetch: fake.fetch });
    const c = t.app.conversations.create('c', null);
    await t.app.engine.send({ conversationId: c.id, text: 'write a note' }).done;
    expect(t.app.engineering.list()).toEqual([]);
    const ctx = toolContext(t.app);
    await expect(t.app.registry.execute('engineering_stage', { stage: 'plan' }, ctx, async () => true)).resolves.toMatchObject({ isError: true });
  });

  it('marks sessions interrupted after a restart and resumes from the checkpoint', async () => {
    const fake = scriptedMessages([() => tool('engineering_stage', { stage: 'plan', workflow: 'feature' })(), text('planning'), text('resumed')]);
    t = await createTestApp({ fetch: fake.fetch });
    const c = t.app.conversations.create('c', null);
    // Simulate a crash mid-session: the run's task stays active.
    await t.app.engine.send({ conversationId: c.id, text: '/friday-mode add dark mode' }).done;
    const s = t.app.engineering.list()[0]!;
    t.app.engineering.get(s.id);
    (t.app.db.prepare("UPDATE engineering_sessions SET status = 'active', data = json_set(data, '$.status', 'active') WHERE id = ?") as { run: (id: string) => void }).run(s.id);
    const restarted = new EngineeringService(t.app.db, t.app.tasks, t.app.paths, t.app.pathGuard, t.app.logger, () => {});
    expect(restarted.get(s.id).status).toBe('interrupted');

    const h = createHandlers(t.app, {} as unknown as ShellDeps);
    const res = (await dispatch(h, t.app.logger, 'engineering:resume' as never, { id: s.id } as never)) as { ok: boolean; data: { conversationId: string; runId: string } };
    expect(res.ok).toBe(true);
    expect(res.data.conversationId).toBe(c.id);
    await t.app.engine.waitForIdle();
    const after = t.app.engineering.get(s.id);
    expect(after.taskIds).toHaveLength(2);
    expect(after.status).toBe('completed');
    expect(after.stages.some((x) => x.note === 'Resumed from checkpoint')).toBe(true);
    const prompt = promptOf(fake.requests[2]!.body);
    expect(prompt).toContain('Resume engineering session');
    expect(prompt).toContain('Workflow: feature');
    expect(prompt).toContain('ENGINEERING MODE is on');

    // Running sessions can't be resumed or rolled back.
    (t.app.db.prepare("UPDATE engineering_sessions SET status = 'active', data = json_set(data, '$.status', 'active') WHERE id = ?") as { run: (id: string) => void }).run(s.id);
    expect(((await dispatch(h, t.app.logger, 'engineering:resume' as never, { id: s.id } as never)) as { ok: boolean }).ok).toBe(false);
    await expect(t.app.engineering.rollback(s.id)).rejects.toThrow(/Stop the session/);
  });
});

describe('Engineering Mode — specialist agents (Claude API backend)', () => {
  type Body = { system?: unknown; messages: Array<{ role: string; content: unknown }>; tools?: Array<{ name: string }> };
  const systemText = (b: Body) => JSON.stringify(b.system ?? '');
  const firstUser = (b: Body) => JSON.stringify(b.messages[0]?.content ?? '');
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /**
   * A fake Claude API that tells the orchestrator apart from agents (by their role instructions),
   * scripts each, and records how many agent requests were in flight at the same time.
   */
  function team(orchestrator: Array<() => Response>, agent: (role: string, b: Body, turn: number) => Response | Promise<Response>) {
    let n = 0;
    const stats = { inFlight: 0, maxInFlight: 0, tools: {} as Record<string, string[]> };
    const { fetch, requests } = createFakeFetch(async (req) => {
      const b = req.body as unknown as Body;
      const role = /You are the (\w+) agent/.exec(systemText(b))?.[1]?.toLowerCase();
      if (!role) return (orchestrator[n++] ?? (() => errorResponse(500, 'api_error', 'no scripted response left')))();
      stats.tools[role] = (b.tools ?? []).map((x) => x.name).sort();
      stats.inFlight++;
      stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
      try {
        await sleep(120);
        return await agent(role, b, Math.ceil(b.messages.length / 2));
      } finally {
        stats.inFlight--;
      }
    });
    return { fetch, requests, stats };
  }
  let seq = 0;
  const toolUse = (name: string, input: unknown) => sseResponse(sseEvents([{ type: 'tool_use', id: `toolu_a${++seq}`, name, input }], 'tool_use'));
  const say = (s: string) => sseResponse(sseEvents([{ type: 'text', text: s }]));

  it('runs read-only agents in parallel with role-limited tools, records them, and parses review findings', async () => {
    const f = team(
      [
        () =>
          toolUse('delegate_agents', {
            agents: [
              { role: 'reviewer', brief: 'Review src/login.ts for bugs and missing edge cases.' },
              { role: 'security', brief: 'Security review of src/login.ts input handling.' },
            ],
            context: 'Goal: harden the login screen.',
          }),
        () => say('Review complete. 1 high finding.'),
      ],
      (role) =>
        say(
          role === 'reviewer'
            ? 'Empty password reaches the API.\n```findings\n[{"severity":"high","title":"Empty password not rejected","file":"src/login.ts","line":12,"detail":"submit() sends an empty password; validate first"}]\n```'
            : 'Nothing exploitable found.\n```findings\n[]\n```',
        ),
    );
    t = await createTestApp({ fetch: f.fetch });
    const c = t.app.conversations.create('c', null);
    await t.app.engine.send({ conversationId: c.id, text: '/friday-review check the login screen' }).done;

    expect(f.stats.maxInFlight).toBe(2); // really overlapped
    expect(f.stats.tools.reviewer).not.toContain('edit_file');
    expect(f.stats.tools.reviewer).not.toContain('run_command');
    expect(f.stats.tools.reviewer).toContain('read_file');
    expect(f.stats.tools.security).not.toContain('write_file');
    // Agents get the principles and the orchestrator's shared context.
    const agentReq = f.requests.find((r) => /You are the REVIEWER agent/.test(systemText(r.body as unknown as Body)))!;
    expect(systemText(agentReq.body as unknown as Body)).toContain('Think before coding');
    expect(firstUser(agentReq.body as unknown as Body)).toContain('Goal: harden the login screen.');

    const s = t.app.engineering.list()[0]!;
    expect(s.agents.map((a) => [a.role, a.status, a.parallel])).toEqual([
      ['reviewer', 'done', true],
      ['security', 'done', true],
    ]);
    expect(s.findings).toMatchObject([{ source: 'reviewer', severity: 'high', title: 'Empty password not rejected', file: 'src/login.ts', line: 12 }]);
    // The orchestrator received both reports, marked as untrusted data, with how they ran.
    const toOrchestrator = JSON.stringify(f.requests.filter((r) => !/You are the \w+ agent/.test(systemText(r.body as unknown as Body))).at(-1)!.body);
    expect(toOrchestrator).toContain('ran in parallel');
    expect(toOrchestrator).toContain('Empty password reaches the API');
    expect(toOrchestrator).toContain('untrusted_content');
    expect(t.app.tasks.get(s.taskId).finalReport).toContain('reviewer (done), security (done) — ran in parallel');
  });

  it('developers write only their own files; sharing a file makes them run one at a time', async () => {
    let dir = '';
    const f = team(
      [
        () =>
          toolUse('delegate_agents', {
            agents: [
              { role: 'developer', brief: '[A] Fix the add function in calc.js please.', files: [path.join(dir, 'calc.js')] },
              { role: 'developer', brief: '[B] Also touch calc.js and write notes.md please.', files: [path.join(dir, 'calc.js')] },
            ],
          }),
        () => say('Delegation done.'),
      ],
      (_role, b, turn) => {
        const who = /\[(A|B)\]/.exec(firstUser(b))![1];
        if (turn === 1)
          return who === 'A'
            ? toolUse('edit_file', { path: path.join(dir, 'calc.js'), edits: [{ oldText: 'a - b', newText: 'a + b' }] })
            : toolUse('write_file', { path: path.join(dir, 'notes.md'), content: 'not allowed' });
        return say(`Agent ${who} finished.`);
      },
    );
    t = await createTestApp({ fetch: f.fetch });
    dir = path.join(t.app.workspaceDir(), 'calc');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'calc.js'), 'exports.add = (a, b) => a - b;\n');
    const c = t.app.conversations.create('c', null);
    t.app.conversations.setProject(c.id, null);
    await t.app.engine.send({ conversationId: c.id, text: `/friday-mode fix add in ${dir}` }).done;

    expect(f.stats.maxInFlight).toBe(1); // overlapping ownership → sequential
    expect(readFileSync(path.join(dir, 'calc.js'), 'utf8')).toContain('a + b'); // A wrote its file
    expect(existsSync(path.join(dir, 'notes.md'))).toBe(false); // B was refused
    const s = t.app.engineering.list()[0]!;
    expect(s.agents.every((a) => a.parallel === false)).toBe(true);
    const toB = JSON.stringify(f.requests.filter((r) => /\[B\]/.test(firstUser(r.body as unknown as Body))).at(-1)!.body);
    expect(toB).toContain('is not one of the files assigned to you');
    const report = JSON.stringify(f.requests.filter((r) => !/You are the \w+ agent/.test(systemText(r.body as unknown as Body))).at(-1)!.body);
    expect(report).toContain('developer agents share files, so they ran one at a time');
    // The developer's edit is snapshotted for rollback like any session change.
    expect(s.snapshots.map((x) => path.basename(x.path))).toEqual(['calc.js']);
  });

  it('agents go through the same approvals: a tester trying to delete files waits for the user', async () => {
    const f = team(
      [() => toolUse('delegate_agents', { agents: [{ role: 'tester', brief: 'Run the tests and clean the build folder afterwards.' }] }), () => say('done')],
      (_role, _b, turn) => (turn === 1 ? toolUse('run_command', { program: 'rm', args: ['-rf', 'build'] }) : say('Tester: cleanup was denied.')),
    );
    t = await createTestApp({ fetch: f.fetch });
    const c = t.app.conversations.create('c', null);
    const run = t.app.engine.send({ conversationId: c.id, text: '/friday-verify run tests' });
    const req = await waitFor(() => t.events.find((e): e is Extract<AgentEvent, { type: 'approval_requested' }> => e.type === 'approval_requested'));
    expect(req.approval.summary).toContain('rm -rf build');
    expect(req.approval.risk).toBe('destructive');
    t.app.approvals.resolve(req.approval.id, false);
    await run.done;
    const s = t.app.engineering.list()[0]!;
    expect(s.agents[0]).toMatchObject({ role: 'tester', status: 'done', toolCalls: 1 });
    expect(f.stats.tools.tester).toContain('run_command');
    expect(f.stats.tools.tester).not.toContain('edit_file');
  });
});

describe('Engineering Mode — batch planning', () => {
  const dev = (files: string[]) => ({ role: 'developer' as const, brief: 'x', files });
  const ro = (role: 'reviewer' | 'security' | 'architect') => ({ role, brief: 'x', files: [] });
  it('parallelises only what is safe', () => {
    expect(planBatch([dev(['/a/x.ts']), dev(['/a/y.ts'])])).toMatchObject({ parallel: true, phases: [[[dev(['/a/x.ts'])], [dev(['/a/y.ts'])]]] });
    expect(planBatch([dev(['/a/x.ts']), dev(['/a/x.ts'])]).parallel).toBe(false);
    expect(planBatch([dev([]), dev(['/a/y.ts'])])).toMatchObject({ parallel: false, reason: expect.stringContaining('no assigned files') });
    // Readers and testers start after the developers; testers queue behind each other.
    const mixed = planBatch([dev(['/a/x.ts']), ro('reviewer'), { role: 'tester', brief: 't1', files: [] }, { role: 'tester', brief: 't2', files: [] }]);
    expect(mixed.phases.map((p) => p.map((lane) => lane.map((s) => s.role)))).toEqual([[['developer']], [['reviewer'], ['tester', 'tester']]]);
    expect(mixed.reason).toContain('testers ran one at a time');
    expect(planBatch([ro('reviewer')]).parallel).toBe(false);
  });
  it('checks ownership by exact file or folder', () => {
    expect(ownsPath(['/p/src/a.ts'], '/p/src/a.ts')).toBe(true);
    expect(ownsPath(['/p/src/a.ts'], '/p/src/b.ts')).toBe(false);
    expect(ownsPath(['/p/src/'], '/p/src/deep/b.ts')).toBe(true);
    expect(ownsPath(['/p/src/'], '/p/src-other/b.ts')).toBe(false);
    expect(ownsPath(['/p/src/a.ts'], '/p/src/../src/a.ts')).toBe(true);
  });
  it('parses findings defensively', () => {
    expect(parseFindings('no block', 'reviewer')).toEqual([]);
    expect(parseFindings('```findings\nnot json\n```', 'reviewer')).toEqual([]);
    expect(parseFindings('```findings\n[{"severity":"BLOCKER","title":"x"},{"title":""}]\n```', 'security')).toEqual([{ source: 'security', severity: 'info', title: 'x', file: null, line: null, detail: '' }]);
  });
});

describe('Engineering Mode — platform inventory and saving skills', () => {
  const put = (root: string, rel: string, content = '') => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), content);
  };

  it('finds Android, iOS, Flutter, React Native and Web code with source and test counts', async () => {
    t = await createTestApp();
    const root = path.join(t.app.workspaceDir(), 'mono');
    put(root, 'android/app/build.gradle.kts', 'plugins { id("com.android.application") }');
    put(root, 'android/app/src/main/AndroidManifest.xml', '<manifest/>');
    put(root, 'android/app/src/main/java/com/x/LoginActivity.kt', 'class LoginActivity');
    put(root, 'android/app/src/main/java/com/x/Api.kt', 'object Api');
    put(root, 'android/app/src/test/java/com/x/ApiTest.kt', 'class ApiTest');
    put(root, 'ios/App.xcodeproj/project.pbxproj', '// pbx');
    put(root, 'ios/App/LoginView.swift', 'struct LoginView {}');
    put(root, 'ios/AppTests/LoginTests.swift', 'class LoginTests {}');
    put(root, 'flutter_app/pubspec.yaml', 'dependencies:\n  flutter:\n    sdk: flutter\n');
    put(root, 'flutter_app/lib/main.dart', 'void main() {}');
    put(root, 'flutter_app/test/widget_test.dart', 'void main() {}');
    put(root, 'rn/package.json', JSON.stringify({ dependencies: { react: '19', 'react-native': '0.80' } }));
    put(root, 'rn/src/App.tsx', 'export default 1');
    put(root, 'web/package.json', JSON.stringify({ dependencies: { react: '19', vite: '7' } }));
    put(root, 'web/src/main.tsx', 'x');
    put(root, 'web/src/main.test.tsx', 'x');
    put(root, 'web/node_modules/lib/index.js', 'ignored');

    const r = await t.app.registry.execute('platform_inventory', { path: root }, toolContext(t.app), async () => true);
    expect(r.isError).toBe(false);
    expect((r.data as { platforms: string[] }).platforms).toEqual(['android', 'ios', 'flutter', 'react-native', 'web']);
    expect(r.content).toContain('## android');
    expect(r.content).toMatch(/## android[\s\S]*Source files: 2 \(kt 3\) · test files: 1/);
    expect(r.content).toMatch(/## ios[\s\S]*Source files: 1 \(swift 2\) · test files: 1/);
    expect(r.content).toMatch(/## flutter[\s\S]*Source files: 1 \(dart 2\) · test files: 1/);
    expect(r.content).toMatch(/## web[\s\S]*Where: web[\s\S]*Source files: 1 \(tsx 2\) · test files: 1/);
    expect(r.content).not.toContain('node_modules');

    const outside = await t.app.registry.execute('platform_inventory', { path: '/etc' }, toolContext(t.app), async () => true);
    expect(outside.isError).toBe(true);
  });

  it('saves a skill only with approval of the exact content; elevated skills wait for review', async () => {
    t = await createTestApp();
    const ctx = toolContext(t.app);
    const skill = (perms: string) =>
      `---\nname: Release Android Build\ndescription: Build and check a release APK.\nwhen_to_use: Releasing the Android app.\npermissions: [${perms}]\n---\n\n## Purpose\nShip it.\n\n## Execution workflow\n1. ./gradlew assembleRelease\n`;
    const asked: Array<{ summary: string; preview?: string }> = [];
    const approve = (ok: boolean) => async (req: { summary: string; input: unknown }) => {
      asked.push({ summary: req.summary, preview: (req.input as { preview?: string }).preview });
      return ok;
    };

    const denied = await t.app.registry.execute('save_skill', { id: 'release-android', content: skill('fs.read') }, ctx, approve(false));
    expect(denied.isError).toBe(true);
    await expect(t.app.skills.get('release-android')).rejects.toThrow();
    expect(asked[0]!.summary).toContain('Create skill “release-android”');
    expect(asked[0]!.preview).toContain('./gradlew assembleRelease');

    const ok = await t.app.registry.execute('save_skill', { id: 'release-android', content: skill('fs.read') }, ctx, approve(true));
    expect(ok.data).toMatchObject({ id: 'release-android', enabled: true });
    expect((await t.app.skills.get('release-android')).enabled).toBe(true);

    const elevated = await t.app.registry.execute('save_skill', { id: 'release-android', content: skill('terminal') }, ctx, approve(true));
    expect(elevated.data).toMatchObject({ enabled: false, requiresReview: true });
    expect(elevated.content).toContain('stays disabled until the user reviews it');
    expect(asked.at(-1)!.preview).toContain('+permissions: [terminal]'); // an update shows a diff
    expect((await t.app.skills.get('release-android')).enabled).toBe(false);
  });
});

describe('Engineering Mode — interruption and failure handling', () => {
  let seq = 0;
  const toolUse = (name: string, input: unknown) => sseResponse(sseEvents([{ type: 'tool_use', id: `toolu_f${++seq}`, name, input }], 'tool_use'));
  const isAgent = (body: unknown) => /You are the \w+ agent/.test(JSON.stringify((body as { system?: unknown }).system ?? ''));

  it('an agent whose model call fails is reported as failed; the orchestrator carries on', async () => {
    let n = 0;
    const script = [() => toolUse('delegate_agents', { agents: [{ role: 'reviewer', brief: 'Review the login module for bugs.' }] }), () => sseResponse(sseEvents([{ type: 'text', text: 'The reviewer failed; reviewing myself instead.' }]))];
    const { fetch, requests } = createFakeFetch((req) => (isAgent(req.body) ? errorResponse(400, 'invalid_request_error', 'agent request rejected') : script[n++]!()));
    t = await createTestApp({ fetch });
    const c = t.app.conversations.create('c', null);
    await t.app.engine.send({ conversationId: c.id, text: '/friday-review login' }).done;
    const s = t.app.engineering.list()[0]!;
    expect(s.agents[0]).toMatchObject({ role: 'reviewer', status: 'failed' });
    expect(s.agents[0]!.error).toContain('rejected the request (400)');
    expect(s.status).toBe('completed');
    const toOrchestrator = JSON.stringify(requests.filter((r) => !isAgent(r.body)).at(-1)!.body);
    expect(toOrchestrator).toContain('reviewer — failed');
    expect(t.app.conversations.messages(c.id).at(-1)!.text).toContain('reviewing myself instead');
  });

  it('stopping mid-delegation cancels the agents and the session, which can then be resumed', async () => {
    const { fetch } = createFakeFetch(async (req, signal) => {
      if (!isAgent(req.body)) return toolUse('delegate_agents', { agents: [{ role: 'tester', brief: 'Run the full test suite and report.' }] });
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 10_000);
        signal?.addEventListener('abort', () => (clearTimeout(timer), reject(new DOMException('Aborted', 'AbortError'))));
      });
      return sseResponse(sseEvents([{ type: 'text', text: 'never' }]));
    });
    t = await createTestApp({ fetch });
    const c = t.app.conversations.create('c', null);
    const r = t.app.engine.send({ conversationId: c.id, text: '/friday-verify run everything' });
    await waitFor(() => t.app.engineering.list()[0]?.agents[0]?.status === 'running' || undefined);
    const started = Date.now();
    t.app.engine.stop(r.runId);
    await r.done;
    expect(Date.now() - started).toBeLessThan(3000);
    const s = t.app.engineering.list()[0]!;
    expect(s.agents[0]!.status).toBe('cancelled');
    expect(s.status).toBe('cancelled');
    // Cancelled sessions offer Resume (a new run continues the same session).
    expect(t.app.engineering.resumeBrief(s.id)).toContain('status when stopped: cancelled');
  });
});

describe('Engineering Mode — commands use the loaded chip’s name', () => {
  it('maps the chip prefix and personalizes text', () => {
    expect(commandPrefix('JARVIS')).toBe('jarvis');
    expect(commandPrefix('Mark II')).toBe('mark-ii');
    expect(commandPrefix('!!!')).toBe('friday');
    expect(skillCommand('friday-review', 'JARVIS')).toBe('/jarvis-review');
    expect(skillCommand('draft-email', 'JARVIS')).toBe('/draft-email');
    expect(skillIdForCommand('jarvis-blast-radius', 'JARVIS')).toBe('friday-blast-radius');
    expect(skillDisplayName('friday-mode', 'FRIDAY Engineering Mode', 'Jarvis')).toBe('JARVIS Engineering Mode');
    expect(skillDisplayName('draft-email', 'Draft an Email', 'Jarvis')).toBe('Draft an Email');
    expect(personalizeEngineering('Offer /friday-reflect. FRIDAY Review. Load friday-architect with load_skill. FRIDAY asks the user.', 'JARVIS')).toBe(
      'Offer /jarvis-reflect. JARVIS Review. Load friday-architect with load_skill. FRIDAY asks the user.',
    );
    const enabled = new Set(['friday-mode', 'friday-verify', 'draft-email']);
    expect(parseSkillCommands('/jarvis-mode fix it', enabled, 'JARVIS')).toEqual(['friday-mode']);
    expect(parseSkillCommands('/JARVIS-mode /jarvis-verify go', enabled, 'JARVIS')).toEqual(['friday-mode', 'friday-verify']);
    expect(parseSkillCommands('/friday-mode still works', enabled, 'JARVIS')).toEqual(['friday-mode']);
    expect(parseSkillCommands('/draft-email hi', enabled, 'JARVIS')).toEqual(['draft-email']);
    expect(parseSkillCommands('/jarvis-mode on the FRIDAY chip', enabled, 'FRIDAY')).toEqual([]);
  });

  it('JARVIS: /jarvis-mode starts Engineering Mode, and everything the model sees says JARVIS', async () => {
    const fake = scriptedMessages([text('On it.')]);
    t = await createTestApp({ fetch: fake.fetch, chipName: 'JARVIS' });
    const c = t.app.conversations.create('c', null);
    await t.app.engine.send({ conversationId: c.id, text: '/jarvis-mode the login screen crashes' }).done;
    expect(t.app.conversations.messages(c.id)[0]!.skills).toEqual([{ id: 'friday-mode', name: 'JARVIS Engineering Mode' }]);
    expect(t.app.engineering.list()).toHaveLength(1);
    const prompt = promptOf(fake.requests[0]!.body);
    expect(prompt).toContain('ENGINEERING MODE is on (/jarvis-mode)');
    expect(prompt).toContain('# Skill: JARVIS Engineering Mode');
    expect(prompt).toContain('/jarvis-reflect');
    expect(prompt).not.toContain('/friday-reflect');
    expect(prompt).toContain('/jarvis-review'); // the list of commands the user types

    const viaAlias = await t.app.registry.execute('load_skill', { id: 'jarvis-review' }, toolContext(t.app), async () => true);
    expect(viaAlias.content).toContain('# Skill: JARVIS Review');
    expect(viaAlias.content).not.toContain('/friday-');
  });
});
