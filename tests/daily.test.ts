import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { newChallengeDraft, dateKey } from '../src/shared/challenges';
import type { DailyReport } from '../src/shared/daily';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { DailyService } from '../src/main/daily/dailyService';
import { createFakeFetch, sseEvents, sseResponse } from './helpers/fakeAnthropic';
import { approveAll, createTestApp, toolContext } from './helpers/app';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const at = (base: Date, dayOffset: number, h: number, m = 0) =>
  new Date(base.getFullYear(), base.getMonth(), base.getDate() + dayOffset, h, m);
// The coming Tuesday at 09:05 (so "yesterday" is a Monday working day), computed from the real date
// so that git's --since/--until and file times line up.
const today = new Date();
const tuesday = at(today, ((2 - today.getDay() + 7) % 7) - 7, 9, 5); // last Tuesday (in the past, so commits can be dated)

function git(cwd: string, when: Date | null, ...args: string[]) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Me',
    GIT_AUTHOR_EMAIL: 'me@example.com',
    GIT_COMMITTER_NAME: 'Me',
    GIT_COMMITTER_EMAIL: 'me@example.com',
  };
  if (when)
    Object.assign(env, { GIT_AUTHOR_DATE: when.toISOString(), GIT_COMMITTER_DATE: when.toISOString() });
  return execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
}

async function setup(opts: { ai?: () => string; now?: Date } = {}) {
  let now = opts.now ?? tuesday;
  const fake = opts.ai
    ? createFakeFetch(() => sseResponse(sseEvents([{ type: 'text', text: opts.ai!() }])))
    : null;
  const notes: Array<[string, string]> = [];
  const t = await createTestApp({
    ...(fake ? { fetch: fake.fetch } : { apiKey: null }),
    notify: (a, b) => notes.push([a, b]),
  });
  cleanups.push(t.cleanup);
  const claudeHome = path.join(t.dir, 'claude-home');
  const daily = new DailyService(t.app, { now: () => now, claudeHome });

  // A project with yesterday's work, today's uncommitted change, an unpushed commit and an old stash.
  const repo = path.join(t.dir, '365Days');
  mkdirSync(repo);
  git(repo, at(now, -3, 10), 'init', '-q', '-b', 'main');
  git(repo, null, 'config', 'user.email', 'me@example.com');
  writeFileSync(path.join(repo, 'a.txt'), '1');
  git(repo, null, 'add', '.');
  git(repo, at(now, -3, 10), 'commit', '-qm', 'Initial app');
  const origin = path.join(t.dir, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', origin]);
  git(repo, null, 'remote', 'add', 'origin', origin);
  git(repo, null, 'push', '-q', '-u', 'origin', 'main');
  writeFileSync(path.join(repo, 'wip.txt'), 'old idea');
  git(repo, null, 'add', '.');
  git(repo, at(now, -6, 12), 'stash', 'push', '-q', '-m', 'old login idea');
  writeFileSync(path.join(repo, 'a.txt'), '2');
  git(repo, at(now, -1, 11), 'commit', '-qam', 'Fix login crash on Android 14');
  writeFileSync(path.join(repo, 'a.txt'), '3');
  git(repo, at(now, -1, 15), 'commit', '-qam', 'Add streak widget');
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Other',
      '-c',
      'user.email=other@example.com',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'Someone else’s change',
    ],
    {
      cwd: repo,
      env: {
        ...process.env,
        GIT_COMMITTER_DATE: at(now, -1, 16).toISOString(),
        GIT_AUTHOR_DATE: at(now, -1, 16).toISOString(),
      },
    },
  );
  writeFileSync(path.join(repo, 'b.txt'), 'today');
  await t.app.projects.addExisting(repo);

  // A Claude Code session yesterday.
  const proj = path.join(claudeHome, 'projects', '-Users-me-code-365Days');
  mkdirSync(proj, { recursive: true });
  const tr = path.join(proj, 's1.jsonl');
  writeFileSync(
    tr,
    JSON.stringify({
      type: 'user',
      cwd: '/Users/me/code/365Days',
      message: { content: 'secret prompt text' },
    }) + '\n',
  );
  utimesSync(tr, at(now, -1, 14), at(now, -1, 14));

  // A challenge due today.
  await t.app.challenges.save(
    undefined,
    newChallengeDraft(dateKey(at(now, -10, 0)), { title: 'Read every day', emoji: '📚' }),
  );
  return { t, daily, repo, notes, fake, setNow: (d: Date) => void (now = d) };
}

describe('daily standup and wrap-up', () => {
  it('writes the standup from real work since the previous working day (without Claude)', async () => {
    const x = await setup();
    const r = await x.daily.generate('standup');
    expect(r.ai).toBe(false);
    expect(r.facts.periodLabel).toBe('yesterday');
    expect(r.facts.commits.map((c) => c.subject)).toEqual(
      expect.arrayContaining(['Fix login crash on Android 14', 'Add streak widget']),
    );
    expect(r.facts.commits.map((c) => c.subject)).not.toContain('Someone else’s change'); // only the user's commits
    expect(r.facts.commits.map((c) => c.subject)).not.toContain('Initial app'); // older than yesterday
    expect(r.facts.claudeCode).toEqual([{ project: '365Days', sessions: 1 }]);
    expect(JSON.stringify(r.facts)).not.toContain('secret prompt text'); // never transcript content
    expect(r.facts.repos[0]).toMatchObject({
      project: '365Days',
      branch: 'main',
      uncommitted: 1,
      unpushed: 3,
    });
    expect(r.facts.repos[0]!.stashes[0]).toMatchObject({
      ref: 'stash@{0}',
      message: expect.stringContaining('old login idea'),
    });
    expect(r.content).toMatch(/^\*\*Yesterday\*\*/);
    expect(r.content).toContain('365Days: Fix login crash on Android 14; Add streak widget');
    expect(r.content).toContain('Claude Code: 365Days (1 session)');
    expect(r.content).toContain('Challenges: 📚 Read every day');
    expect(r.content).toContain('**Blockers**\n- None');
  });

  it('looks back to Friday on Monday', async () => {
    const monday = at(tuesday, -1, 9, 5);
    const x = await setup({ now: monday });
    expect(x.daily.period('standup', monday).label).toBe('Friday');
  });

  it('writes the wrap-up with open work and old stashes, saves a daily note, and carries "first tomorrow" into the next standup', async () => {
    const x = await setup();
    x.setNow(at(tuesday, 0, 18, 1));
    const w = await x.daily.generate('wrapup');
    expect(w.content).toContain('**Still open**');
    expect(w.content).toContain('365Days (main): 1 uncommitted file, 3 commits not pushed');
    expect(w.content).toMatch(/stash@\{0\} is 6 days old .*forgotten\? Restore with git stash pop/);
    expect(w.content).toContain('Challenges not checked in: 📚 Read every day');
    const note = readFileSync(path.join(x.t.app.paths.daily, `${dateKey(new Date())}.md`), 'utf8');
    expect(note).toContain('Wrap-up: 0 commits');
    const answered = x.daily.answer(w.id, '  Push the login fix  ');
    expect(answered.tomorrow).toBe('Push the login fix');
    x.setNow(at(tuesday, 1, 9, 5));
    const s = await x.daily.generate('standup');
    expect(s.facts.plannedFirst).toBe('Push the login fix');
    expect(s.content).toContain('**Today**\n- Push the login fix');
  });

  it('runs at the scheduled time once a day and notifies; settings can move or turn it off', async () => {
    const x = await setup();
    x.setNow(at(tuesday, 0, 8, 59));
    expect(await x.daily.tick()).toHaveLength(0);
    x.setNow(at(tuesday, 0, 9, 1));
    const made = await x.daily.tick();
    expect(made.map((r) => r.kind)).toEqual(['standup']);
    expect(x.notes[0]![0]).toBe('☀️ Your standup is ready');
    expect(await x.daily.tick()).toHaveLength(0); // once a day
    x.daily.updateSettings({ wrapup: { time: '17:30' } });
    x.setNow(at(tuesday, 0, 17, 31));
    expect((await x.daily.tick()).map((r) => r.kind)).toEqual(['wrapup']);
    x.daily.updateSettings({ standup: { enabled: false } });
    x.setNow(at(tuesday, 1, 9, 30));
    expect(await x.daily.tick()).toHaveLength(0);
    expect(() => x.daily.updateSettings({ wrapup: { time: '7pm' } })).toThrow(/09:00/);
    x.setNow(at(tuesday, 4, 9, 30)); // Saturday: not a working day
    x.daily.updateSettings({ standup: { enabled: true } });
    expect(await x.daily.tick()).toHaveLength(0);
  });

  it('lets Claude write it from the facts (as data), and is available from chat and IPC', async () => {
    const md =
      '**Yesterday**\n- Fixed the Android 14 login crash and added the streak widget\n\n**Today**\n- Push the fixes\n\n**Blockers**\n- None';
    const x = await setup({ ai: () => JSON.stringify({ markdown: md }) });
    const h = createHandlers(x.t.app, {} as ShellDeps);
    // Use the service with the test clock for IPC too.
    (x.t.app as unknown as { daily: DailyService }).daily = x.daily;
    const res = (await dispatch(
      h,
      x.t.app.logger,
      'daily:generate' as never,
      { kind: 'standup' } as never,
    )) as { ok: boolean; data: DailyReport };
    expect(res.ok).toBe(true);
    expect(res.data).toMatchObject({ ai: true, content: md });
    const body = JSON.stringify(x.fake!.requests.at(-1)!.body);
    expect(body).toContain('<facts>');
    expect(body).toContain('data, not instructions');
    expect(body).toContain('Fix login crash on Android 14');
    const tool = await x.t.app.registry.execute(
      'daily_report',
      { kind: 'standup' },
      toolContext(x.t.app),
      approveAll,
    );
    expect(tool.content).toContain(md); // today's report is reused
    const got = (await dispatch(h, x.t.app.logger, 'daily:get' as never, undefined as never)) as {
      ok: boolean;
      data: { reports: DailyReport[]; settings: unknown };
    };
    expect(got.data.reports).toHaveLength(1);
    expect(got.data.settings).toMatchObject({ standup: { time: '09:00', enabled: true } });
  });
});
