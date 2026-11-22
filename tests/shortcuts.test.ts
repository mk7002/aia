import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  describeStep,
  fillVariables,
  prettyVariables,
  SHORTCUT_TEMPLATES,
  splitArgs,
  instantiateTemplate,
  type ShortcutDraft,
} from '../src/shared/shortcuts';
import { globToRegExp, validateDraft, type DesktopHooks } from '../src/main/shortcuts/shortcutService';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { createFakeFetch, sseEvents, sseResponse } from './helpers/fakeAnthropic';
import { approveAll, createTestApp, denyAll, toolContext, waitFor, type TestApp } from './helpers/app';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function fakeDesktop() {
  const calls: Array<[string, string]> = [];
  let clipboard = '';
  const d: DesktopHooks & { calls: typeof calls; clip: () => string; setClip: (t: string) => void } = {
    calls,
    clip: () => clipboard,
    setClip: (t) => (clipboard = t),
    openPath: async (p) => void calls.push(['openPath', p]),
    openExternal: async (u) => void calls.push(['openExternal', u]),
    revealPath: (p) => void calls.push(['reveal', p]),
    readClipboard: async () => clipboard,
    writeClipboard: async (t) => void (clipboard = t),
  };
  return d;
}

async function app(opts: { fetch?: typeof fetch } = {}) {
  const notes: Array<[string, string]> = [];
  const desktop = fakeDesktop();
  const t = await createTestApp({ ...opts, desktop, notify: (a, b) => notes.push([a, b]) });
  cleanups.push(t.cleanup);
  return Object.assign(t, { notes, desktop });
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com',
    },
  }).trim();

/** A repo on main with a `release` branch and uncommitted work on main. */
function repo(t: TestApp): string {
  const dir = path.join(t.dir, 'my-app');
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'init');
  git(dir, 'branch', 'release');
  writeFileSync(path.join(dir, 'README.md'), 'work in progress\n');
  writeFileSync(path.join(dir, 'notes.txt'), 'untracked\n');
  return dir;
}

async function authorize(t: TestApp, dir: string) {
  await t.app.settings.update({ workspace: { authorizedDirectories: [dir] } });
}

const buildDraft = (folder: string): ShortcutDraft => {
  const d = instantiateTemplate(SHORTCUT_TEMPLATES.find((x) => x.key === 'build-from-branch')!);
  d.folder = folder;
  // A stand-in for `flutter build apk`: create the artifact the real build would produce.
  const build = d.steps.find((s) => s.id === 'build')!;
  build.params = {
    folder: '{{folder}}',
    program: 'mkdir',
    args: ['-p', 'build/app/outputs/flutter-apk'],
    timeoutMinutes: 1,
  };
  d.steps.splice(d.steps.indexOf(build) + 1, 0, {
    id: 'touch',
    type: 'command',
    params: {
      folder: '{{folder}}',
      program: 'touch',
      args: ['build/app/outputs/flutter-apk/app-release.apk'],
      timeoutMinutes: 1,
    },
  });
  d.steps = d.steps.filter((s) => s.id !== 'pull'); // no remote in the test repo
  return d;
};

describe('shortcut definitions', () => {
  it('validates steps, folders and variables with readable errors', () => {
    expect(() => validateDraft({ name: 'x', steps: [] })).toThrow(/at least one step/);
    expect(() => validateDraft({ name: 'x', steps: [{ id: 's1', type: 'notify', params: {} }] })).toThrow(
      /Step 1 \(Show notification\): Add a title|expected string/,
    );
    expect(() => validateDraft(buildDraft(''))).toThrow(/Choose the folder/);
    expect(() =>
      validateDraft({
        name: 'x',
        steps: [{ id: 's1', type: 'notify', params: { title: '{{input.nope}}' } }],
      }),
    ).toThrow(/no input called “nope”/);
    expect(() =>
      validateDraft({
        name: 'x',
        steps: [
          { id: 's1', type: 'notify', params: { title: '{{steps.s2.output}}' } },
          { id: 's2', type: 'read_clipboard', params: {} },
        ],
      }),
    ).toThrow(/isn't an earlier step/);
    expect(() =>
      validateDraft({
        name: 'x',
        steps: [{ id: 's1', type: 'git', params: { folder: '/x', action: 'switch' } }],
      }),
    ).toThrow(/branch/);
    expect(() =>
      validateDraft({
        name: 'x',
        steps: [
          { id: 'a', type: 'read_clipboard', params: {} },
          { id: 'a', type: 'read_clipboard', params: {} },
        ],
      }),
    ).toThrow(/Two steps/);
    for (const tpl of SHORTCUT_TEMPLATES) {
      const d = instantiateTemplate(tpl);
      if (tpl.forDevelopers) d.folder = '/tmp/project';
      expect(() => validateDraft(d), tpl.key).not.toThrow();
    }
  });

  it('fills variables, splits arguments, matches globs and describes steps', () => {
    expect(
      fillVariables('{{input.branch}} → {{steps.find.output}} ({{previous}}) {{folder}} {{nope}}', {
        inputs: { branch: 'release' },
        outputs: { find: '/a.apk' },
        previous: 'p',
        shortcut: 'S',
        folder: '/repo',
      }),
    ).toBe('release → /a.apk (p) /repo {{nope}}');
    expect(splitArgs('build apk --name "My App" \'x y\'')).toEqual([
      'build',
      'apk',
      '--name',
      'My App',
      'x y',
    ]);
    expect(globToRegExp('build/**/*.apk').test('build/app/outputs/flutter-apk/app-release.apk')).toBe(true);
    expect(globToRegExp('build/**/*.apk').test('build/app.apk')).toBe(true);
    expect(globToRegExp('*.apk').test('build/app.apk')).toBe(false);
    expect(globToRegExp('**/*.ipa').test('x/y/Runner.ipa')).toBe(true);
    const d = buildDraft('/Users/me/my-app');
    expect(describeStep(d.steps[0]!, d.folder)).toBe(
      'git stash (save uncommitted changes, incl. new files) in ~/my-app',
    );
    expect(describeStep(d.steps[1]!, d.folder)).toBe('git switch {{input.branch}} in ~/my-app');
    expect(prettyVariables(describeStep(d.steps[1]!, d.folder), d.steps, d.inputs)).toBe(
      'git switch ‹Branch› in ~/my-app',
    );
    expect(prettyVariables('{{steps.find.output}} / {{previous}}', d.steps)).toBe(
      `‹result of step ${d.steps.findIndex((x) => x.id === 'find') + 1}› / ‹previous result›`,
    );
  });
});

describe('running shortcuts', () => {
  it('build from branch: stashes, switches, builds, finds the app and notifies with its path', async () => {
    const t = await app();
    const dir = repo(t);
    await authorize(t, dir);
    const s = await t.app.shortcuts.save(undefined, buildDraft(dir));
    expect(s.trusted).toBe(false);
    expect(() => t.app.shortcuts.start(s.id, { branch: 'release' })).toThrow(/Review this shortcut/);
    t.app.shortcuts.trust(s.id);

    const started = t.app.shortcuts.start(s.id, { branch: 'release' });
    const run = (await t.app.shortcuts.waitFor(started.id))!;
    expect(run.steps.map((x) => [x.stepId, x.status, x.error])).toEqual([
      ['stash', 'done', null],
      ['switch', 'done', null],
      ['build', 'done', null],
      ['touch', 'done', null],
      ['find', 'done', null],
      ['notify', 'done', null],
    ]);
    expect(run.status).toBe('completed');
    const apk = path.join(
      await import('node:fs').then((f) => f.realpathSync(dir)),
      'build/app/outputs/flutter-apk/app-release.apk',
    );
    expect(run.output).toBe(apk);
    expect(run.outputIsPath).toBe(true);
    expect(git(dir, 'branch', '--show-current')).toBe('release');
    expect(git(dir, 'stash', 'list')).toMatch(/FRIDAY shortcut “Build app from branch”/);
    expect(existsSync(path.join(dir, 'notes.txt'))).toBe(false); // untracked work was stashed too
    expect(t.notes).toContainEqual(['Build ready: release', apk]);
    // Tracked as a task with a report; the shortcut remembers its last run.
    const task = t.app.tasks.get(run.taskId!);
    expect(task.status).toBe('completed');
    expect(task.finalReport).toMatch(/2. Switch branch — done/);
    expect(t.app.shortcuts.get(s.id).lastStatus).toBe('completed');
    expect(t.app.shortcuts.runs(s.id)[0]!.id).toBe(run.id);

    // Editing the steps requires a new review.
    const d = buildDraft(dir);
    d.steps[2]!.params = { ...d.steps[2]!.params, args: ['-p', 'other'] };
    expect((await t.app.shortcuts.save(s.id, d)).trusted).toBe(false);
    // Renaming alone does not.
    t.app.shortcuts.trust(s.id);
    expect((await t.app.shortcuts.save(s.id, { ...d, name: 'Renamed' })).trusted).toBe(true);
  });

  it('stops at a failing step (unless allowed to continue), notifies, and keeps policy limits', async () => {
    const t = await app();
    const dir = path.join(t.dir, 'work');
    mkdirSync(dir);
    await authorize(t, dir);
    const s = await t.app.shortcuts.save(undefined, {
      name: 'Fails',
      folder: dir,
      notifyOnFinish: true,
      steps: [
        {
          id: 'a',
          type: 'command',
          continueOnError: true,
          params: { folder: '{{folder}}', program: 'false' },
        },
        { id: 'b', type: 'command', params: { folder: '{{folder}}', program: 'sudo', args: ['ls'] } },
        { id: 'c', type: 'notify', params: { title: 'never' } },
      ],
    });
    t.app.shortcuts.trust(s.id);
    const run = (await t.app.shortcuts.waitFor(t.app.shortcuts.start(s.id).id))!;
    expect(run.status).toBe('failed');
    expect(run.steps.map((x) => x.status)).toEqual(['failed', 'failed', 'skipped']);
    expect(run.steps[1]!.error).toMatch(/Denied by FRIDAY's permission policy/);
    expect(t.notes.some(([title]) => title === '⚡ Fails failed')).toBe(true);
    expect(t.notes.some(([title]) => title === 'never')).toBe(false);
  });

  it('rejects unsafe input values and folders FRIDAY may not use', async () => {
    const t = await app();
    const dir = repo(t);
    await authorize(t, dir);
    const s = await t.app.shortcuts.save(undefined, buildDraft(dir));
    t.app.shortcuts.trust(s.id);
    expect(() => t.app.shortcuts.start(s.id, { branch: '--force' })).toThrow(/isn't a valid branch/);

    const c = await t.app.shortcuts.save(undefined, {
      name: 'Echo',
      folder: dir,
      inputs: [{ id: 'x', label: 'X', type: 'text' }],
      steps: [
        {
          id: 'e',
          type: 'command',
          params: { folder: '{{folder}}', program: 'echo', args: ['{{input.x}}'] },
        },
      ],
    });
    t.app.shortcuts.trust(c.id);
    const bad = (await t.app.shortcuts.waitFor(t.app.shortcuts.start(c.id, { x: '--version' }).id))!;
    expect(bad.steps[0]!.error).toMatch(/can't start with “-”/);
    const ok = (await t.app.shortcuts.waitFor(t.app.shortcuts.start(c.id, { x: 'hello world' }).id))!;
    expect(ok.output).toBe('hello world');

    // Folders FRIDAY may not use are refused when saving, with a hint to allow them.
    await expect(
      t.app.shortcuts.save(undefined, {
        name: 'Outside',
        folder: '/etc',
        steps: [{ id: 'l', type: 'command', params: { folder: '{{folder}}', program: 'ls' } }],
      }),
    ).rejects.toThrow(/isn't allowed to use \/etc yet/);
    await expect(
      t.app.shortcuts.save(undefined, {
        name: 'Dest',
        folder: dir,
        steps: [
          { id: 'f', type: 'find_file', params: { folder: '/private/var/somewhere', pattern: '*.apk' } },
        ],
      }),
    ).rejects.toThrow(/Choose…/);
    // An empty step folder means the shortcut's folder.
    const empty = await t.app.shortcuts.save(undefined, {
      name: 'Empty folder',
      folder: dir,
      steps: [{ id: 'l', type: 'command', params: { folder: '', program: 'ls' } }],
    });
    expect(empty.steps[0]!.params.folder).toBe('{{folder}}');
    await expect(
      t.app.shortcuts.save(undefined, {
        name: 'No folder',
        steps: [{ id: 'l', type: 'command', params: { folder: '', program: 'ls' } }],
      }),
    ).rejects.toThrow(/Works in folder/);
  });

  it('everyday steps: clipboard → Ask FRIDAY with a skill → copy → notify', async () => {
    const { fetch, requests } = createFakeFetch(() =>
      sseResponse(sseEvents([{ type: 'text', text: 'They are going to the market tomorrow.' }])),
    );
    const t = await app({ fetch });
    t.desktop.setClip('their going to the market tomorow');
    const s = await t.app.shortcuts.save(
      undefined,
      instantiateTemplate(SHORTCUT_TEMPLATES.find((x) => x.key === 'fix-clipboard')!),
    );
    t.app.shortcuts.trust(s.id);
    const run = (await t.app.shortcuts.waitFor(t.app.shortcuts.start(s.id).id))!;
    expect(run.status).toBe('completed');
    expect(t.desktop.clip()).toBe('They are going to the market tomorrow.');
    expect(t.notes).toContainEqual(['Corrected text copied', 'They are going to the market tomorrow.']);
    const prompt = JSON.stringify(
      requests.filter((r) => r.url.includes('/v1/messages')).at(-1)!.body!.messages,
    );
    expect(prompt).toContain('# Skill: Correct Grammar');
    expect(prompt).toContain('their going to the market tomorow');

    t.desktop.setClip('   ');
    const empty = (await t.app.shortcuts.waitFor(t.app.shortcuts.start(s.id).id))!;
    expect(empty.steps[0]!.error).toMatch(/clipboard has no text/);
  });

  it('opens websites and files, waits, and can be cancelled', async () => {
    const t = await app();
    const s = await t.app.shortcuts.save(undefined, {
      name: 'Morning',
      steps: [
        { id: 'o', type: 'open', params: { target: 'https://calendar.google.com' } },
        { id: 'f', type: 'open', params: { target: t.dir } },
        { id: 'w', type: 'wait', params: { seconds: 60 } },
        { id: 'n', type: 'notify', params: { title: 'after' } },
      ],
    });
    t.app.shortcuts.trust(s.id);
    const started = t.app.shortcuts.start(s.id);
    await waitFor(() => t.app.shortcuts.activeRuns()[0]?.steps[2]?.status === 'running');
    expect(() => t.app.shortcuts.start(s.id)).toThrow(/already running/);
    t.app.shortcuts.cancel(started.id);
    const run = (await t.app.shortcuts.waitFor(started.id))!;
    expect(run.status).toBe('cancelled');
    expect(run.steps.map((x) => x.status)).toEqual(['done', 'done', 'cancelled', 'cancelled']);
    expect(t.desktop.calls).toEqual([
      ['openExternal', 'https://calendar.google.com'],
      ['openPath', t.dir],
    ]);
    expect(t.notes.some(([x]) => x === 'after')).toBe(false);
  });
});

describe('shortcuts IPC and chat tools', () => {
  it('folder picking authorizes the folder; branches are listed; reveal needs an existing path', async () => {
    const t = await app();
    const dir = repo(t);
    const h = createHandlers(t.app, {
      selectDirectory: async () => dir,
      showItemInFolder: () => {},
    } as unknown as ShellDeps);
    const invoke = async (c: string, a?: unknown) =>
      (await dispatch(h, t.app.logger, c as never, a as never)) as {
        ok: boolean;
        data?: unknown;
        error?: { message: string };
      };
    const picked = (await invoke('shortcuts:pickFolder')).data as string;
    expect(t.app.pathGuard.isAuthorized(picked)).toBe(true);
    expect(((await invoke('shortcuts:branches', { folder: picked })).data as string[]).sort()).toEqual([
      'main',
      'release',
    ]);
    const saved = await invoke('shortcuts:save', { shortcut: buildDraft(picked) });
    expect(saved.ok).toBe(true);
    const sid = (saved.data as { id: string }).id;
    expect((await invoke('shortcuts:run', { id: sid, inputs: { branch: 'release' } })).ok).toBe(false); // needs review
    await invoke('shortcuts:trust', { id: sid });
    const run = (await invoke('shortcuts:run', { id: sid, inputs: { branch: 'release' } })).data as {
      id: string;
    };
    await t.app.shortcuts.waitFor(run.id);
    expect((await invoke('shortcuts:pin', { id: sid, pinned: false })).ok).toBe(true);
    expect((await invoke('shortcuts:reveal', { path: '/definitely/not/here' })).ok).toBe(false);
    expect((await invoke('shortcuts:save', { shortcut: { name: '', steps: [] } })).error?.message).toMatch(
      /name/,
    );
  });

  it('FRIDAY can list and run shortcuts from chat, always asking first', async () => {
    const t = await app();
    const s = await t.app.shortcuts.save(undefined, {
      name: 'Say hi',
      steps: [{ id: 'n', type: 'notify', params: { title: 'Hi from a shortcut' } }],
    });
    t.app.shortcuts.trust(s.id);
    const ctx = toolContext(t.app);
    const list = await t.app.registry.execute('list_shortcuts', {}, ctx, approveAll);
    expect(list.content).toContain('“Say hi”');
    const denied = await t.app.registry.execute('run_shortcut', { shortcut: 'say hi' }, ctx, denyAll);
    expect(denied.isError).toBe(true);
    expect(t.notes).toHaveLength(0);
    const ok = await t.app.registry.execute('run_shortcut', { shortcut: 'Say hi' }, ctx, approveAll);
    expect(ok.content).toMatch(/Shortcut “Say hi” completed/);
    expect(t.notes).toContainEqual(['Hi from a shortcut', '']);
    expect(
      (await t.app.registry.execute('run_shortcut', { shortcut: 'nope' }, ctx, approveAll)).content,
    ).toMatch(/No shortcut called/);
  });
});

describe('shortcut folders', () => {
  it('normalizes folder paths and builds a tree with counts', async () => {
    const { normalizeCategory, folderTree, reparent, isInFolder, expandFolders } =
      await import('../src/shared/shortcuts');
    expect(normalizeCategory('  Work / Android//365Days ')).toBe('Work/Android/365Days');
    expect(normalizeCategory('a/b/c/d/e/f/g')).toBe('a/b/c/d/e');
    expect(normalizeCategory('/ / ')).toBe('');
    expect(normalizeCategory('Bad\u0007\\name')).toBe('Badname');
    expect(expandFolders(['Work/Android', 'Home'])).toEqual(['Home', 'Work', 'Work/Android']);
    expect(isInFolder('Work/Android', 'Work')).toBe(true);
    expect(isInFolder('Workout', 'Work')).toBe(false);
    expect(reparent('Work/Android/365', 'Work/Android', 'Mobile')).toBe('Mobile/365');
    expect(reparent('Work/Android', 'Work/Android', '')).toBe('');
    expect(reparent('Home', 'Work', 'X')).toBe('Home');
    const tree = folderTree(
      ['Empty'],
      [{ category: 'Work/Android' }, { category: 'Work' }, { category: undefined }],
    );
    expect(tree.map((n) => [n.path, n.count])).toEqual([
      ['Empty', 0],
      ['Work', 2],
    ]);
    expect(tree[1]!.children.map((n) => [n.path, n.count])).toEqual([['Work/Android', 1]]);
  });

  it('files, renames and removes folders without deleting shortcuts or needing a new review', async () => {
    const t = await app();
    const svc = t.app.shortcuts;
    const mk = (name: string, category?: string) =>
      svc.save(undefined, { name, category, steps: [{ id: 's1', type: 'notify', params: { title: name } }] });
    const apk = await mk('Build APK', ' Work / Android ');
    const ios = await mk('Build iOS', 'Work/iOS');
    const plan = await mk('Plan my day');
    expect(apk.category).toBe('Work/Android');
    expect(plan.category).toBeUndefined();
    svc.trust(apk.id);

    expect(svc.createFolder('Home/Kitchen')).toEqual([
      'Home',
      'Home/Kitchen',
      'Work',
      'Work/Android',
      'Work/iOS',
    ]);
    expect(() => svc.createFolder(' / ')).toThrow(/name/);

    // Moving does not change what runs, so the shortcut stays reviewed.
    const moved = svc.move(apk.id, 'Work/Android/365Days');
    expect(moved).toMatchObject({ category: 'Work/Android/365Days', trusted: true });

    // Renaming a folder carries its subfolders and shortcuts.
    svc.renameFolder('Work', 'Office');
    expect(svc.get(apk.id).category).toBe('Office/Android/365Days');
    expect(svc.get(ios.id).category).toBe('Office/iOS');
    expect(svc.folders()).not.toContain('Work');
    expect(() => svc.renameFolder('Office', 'Office/Inner')).toThrow(/inside itself/);
    expect(() => svc.renameFolder('Office/iOS', 'Home')).toThrow(/already a folder/);

    // Removing a folder moves everything up a level; nothing is deleted.
    svc.deleteFolder('Office/Android');
    expect(svc.get(apk.id).category).toBe('Office/365Days');
    svc.deleteFolder('Office');
    expect(svc.list().map((s) => [s.name, s.category ?? ''])).toEqual([
      ['Build APK', '365Days'],
      ['Build iOS', 'iOS'],
      ['Plan my day', ''],
    ]);
    expect(svc.get(apk.id).trusted).toBe(true);
    svc.move(apk.id, '');
    expect(svc.get(apk.id).category).toBeUndefined();
    expect(svc.folders()).toEqual(['365Days', 'Home', 'Home/Kitchen', 'iOS']);
  });

  it('lets FRIDAY list a folder and file a shortcut from chat', async () => {
    const t = await app();
    await t.app.shortcuts.save(undefined, {
      name: 'Build APK',
      steps: [{ id: 's1', type: 'notify', params: { title: 'x' } }],
    });
    await t.app.shortcuts.save(undefined, {
      name: 'Plan my day',
      category: 'Personal',
      steps: [{ id: 's1', type: 'notify', params: { title: 'x' } }],
    });
    const ctx = toolContext(t.app);
    const filed = await t.app.registry.execute(
      'file_shortcut',
      { shortcut: 'build apk', folder: 'Work/Android' },
      ctx,
      approveAll,
    );
    expect(filed.content).toBe('Moved “Build APK” to 📁 Work/Android.');
    const listed = await t.app.registry.execute('list_shortcuts', { folder: 'Work' }, ctx, approveAll);
    expect(listed.content).toContain('“Build APK”');
    expect(listed.content).toContain('in 📁 Work/Android');
    expect(listed.content).not.toContain('Plan my day');
    expect(
      (await t.app.registry.execute('list_shortcuts', { folder: 'Nope' }, ctx, approveAll)).content,
    ).toBe('No shortcuts in the folder “Nope”.');
  });

  it('handles folder IPC with validated input', async () => {
    const t = await app();
    const h = createHandlers(t.app, {} as ShellDeps);
    const invoke = async (c: string, a?: unknown) =>
      (await dispatch(h, t.app.logger, c as never, a as never)) as { ok: boolean; data?: unknown };
    expect(await invoke('shortcuts:createFolder', { folder: 'Work/Android' })).toMatchObject({
      ok: true,
      data: ['Work', 'Work/Android'],
    });
    expect(await invoke('shortcuts:renameFolder', { from: 'Work', to: 'Office' })).toMatchObject({
      ok: true,
      data: ['Office', 'Office/Android'],
    });
    expect(await invoke('shortcuts:deleteFolder', { folder: 'x'.repeat(400) })).toMatchObject({ ok: false });
    expect(await invoke('shortcuts:folders', undefined)).toMatchObject({
      ok: true,
      data: ['Office', 'Office/Android'],
    });
  });
});

describe('Claude doing work inside a shortcut', () => {
  it('code-reviews a branch: Claude reads the diff with its tools and the review is the result', async () => {
    let call = 0;
    const review =
      '## Summary\nAdds a greeting.\n\n## Issues\n🟡 greet.js:1 — no newline at end of file.\n\n## Verdict\nApprove with comments';
    const { fetch, requests } = createFakeFetch(() =>
      ++call === 1
        ? sseResponse(
            sseEvents(
              [
                {
                  type: 'tool_use',
                  id: 'toolu_1',
                  name: 'git_diff',
                  input: { repo: dirRef.dir, ref: 'main...feature' },
                },
              ],
              'tool_use',
            ),
          )
        : sseResponse(sseEvents([{ type: 'text', text: review }])),
    );
    const dirRef = { dir: '' };
    const t = await app({ fetch });
    const dir = path.join(t.dir, 'review-me');
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'README.md'), 'hello\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'init');
    git(dir, 'switch', '-q', '-c', 'feature');
    writeFileSync(path.join(dir, 'greet.js'), 'export const greet = (n) => `Hi ${n}`');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'Add greeting');
    git(dir, 'switch', '-q', 'main');
    dirRef.dir = dir;
    await authorize(t, dir);

    const tpl = SHORTCUT_TEMPLATES.find((x) => x.key === 'review-branch')!;
    const s = await t.app.shortcuts.save(undefined, { ...instantiateTemplate(tpl), folder: dir });
    t.app.shortcuts.trust(s.id);
    const run = (await t.app.shortcuts.waitFor(
      t.app.shortcuts.start(s.id, { branch: 'feature', base: 'main' }).id,
    ))!;

    expect(run.steps.map((x) => [x.stepId, x.status])).toEqual([
      ['fetch', 'done'], // no remote here; if fetching fails (offline) the review still goes ahead
      ['review', 'done'],
      ['copy', 'done'],
      ['notify', 'done'],
    ]);
    expect(run.status).toBe('completed');
    expect(run.steps[1]!.output).toBe(review);
    expect(t.desktop.clip()).toBe(review);
    expect(t.notes).toContainEqual([
      'Code review ready: feature',
      'Copied to the clipboard. Open the shortcut to read it.',
    ]);
    // Claude was told what to review, and its git_diff call really returned the branch's change.
    const first = JSON.stringify(requests[0]!.body);
    expect(first).toContain('git branch “feature” compared with “main”');
    expect(first).toContain('Review only. Do not edit files');
    const toolResult = JSON.stringify(requests[1]!.body);
    expect(toolResult).toContain('greet.js');
    expect(toolResult).toContain('export const greet');
    // Reviewing changed nothing in the repository.
    expect(git(dir, 'branch', '--show-current')).toBe('main');
    expect(git(dir, 'status', '--porcelain')).toBe('');
  });

  it('tests a website: failing test cases still reach Claude, which writes the report', async () => {
    const report = '**Verdict** ❌ FAIL\n\n1 of 2 tests failed: TC02 search.\n\n**Conclusion** Search is broken.';
    const { fetch, requests } = createFakeFetch(() => sseResponse(sseEvents([{ type: 'text', text: report }])));
    const t = await app({ fetch });
    const dir = path.join(t.dir, 'site-tests');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', private: true, scripts: { test: 'node run.js' } }));
    writeFileSync(
      path.join(dir, 'run.js'),
      "console.log('  ✓ TC01 home page loads (1.2s)');\nconsole.log('  ✘ TC02 search for TCS (20.0s)');\nconsole.error('Error: expected #stockSymbol to be TCS.NS');\nconsole.log('  1 failed, 1 passed');\nprocess.exit(1);\n",
    );
    await authorize(t, dir);

    const tpl = SHORTCUT_TEMPLATES.find((x) => x.key === 'test-website')!;
    expect(() => validateDraft({ ...instantiateTemplate(tpl), folder: dir })).not.toThrow();
    const s = await t.app.shortcuts.save(undefined, { ...instantiateTemplate(tpl), folder: dir });
    t.app.shortcuts.trust(s.id);
    const run = (await t.app.shortcuts.waitFor(t.app.shortcuts.start(s.id, {}).id))!;

    expect(run.steps.map((x) => [x.stepId, x.status])).toEqual([
      ['tests', 'failed'], // some tests failed…
      ['report', 'done'], // …and the report is still written
      ['copy', 'done'],
      ['notify', 'done'],
    ]);
    expect(run.steps[0]!.error).toMatch(/npm exited with code 1/);
    expect(run.steps[0]!.output).toContain('✘ TC02 search for TCS');
    expect(run.steps[1]!.output).toBe(report);
    expect(t.desktop.clip()).toBe(report);
    // Claude received the real test output, including the failure details from stderr.
    const prompt = JSON.stringify(requests[0]!.body);
    expect(prompt).toContain('✘ TC02 search for TCS');
    expect(prompt).toContain('expected #stockSymbol to be TCS.NS');
    expect(prompt).toContain('[exit code 1]');
    expect(prompt).toContain('**Conclusion**');
  });
});
