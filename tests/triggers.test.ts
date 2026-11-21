import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ShortcutDraft, ShortcutTrigger } from '../src/shared/shortcuts';
import { RUNS_PER_HOUR, TriggerService } from '../src/main/shortcuts/triggerService';
import { createTestApp } from './helpers/app';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup() {
  const notes: Array<[string, string]> = [];
  const t = await createTestApp({ notify: (a, b) => notes.push([a, b]) });
  cleanups.push(t.cleanup);
  let now = new Date(2026, 10, 23, 9, 0); // Monday 23 Nov 2026, 09:00
  let procs: string[] = [];
  const triggers = new TriggerService(t.app, { now: () => now, processes: async () => procs });
  const svc = t.app.shortcuts;
  const save = async (trigger: ShortcutTrigger, extra: Partial<ShortcutDraft> = {}, trust = true) => {
    const s = await svc.save(undefined, {
      name: `Auto ${trigger.type}`,
      triggers: [trigger],
      steps: [
        {
          id: 'n',
          type: 'notify',
          params: {
            title: 'Ran',
            message: 'file={{trigger.file}} commit={{trigger.commit}} app={{trigger.app}}',
          },
        },
      ],
      ...extra,
    });
    if (trust) svc.trust(s.id);
    return svc.get(s.id);
  };
  const settle = async () => {
    for (const r of svc.activeRuns()) await svc.waitFor(r.id);
  };
  const ran = () => notes.filter(([title]) => title === 'Ran').map(([, body]) => body);
  return {
    t,
    svc,
    triggers,
    save,
    settle,
    ran,
    notes,
    at: (d: Date) => void (now = d),
    procs: (p: string[]) => void (procs = p),
  };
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

describe('shortcut triggers', () => {
  it('runs on schedule once per day at the time, only on chosen days, and not when hours late', async () => {
    const x = await setup();
    const s = await x.save({
      id: 't1',
      type: 'schedule',
      enabled: true,
      time: '09:30',
      days: [1, 2, 3, 4, 5],
    });
    expect(await x.triggers.tick()).toBe(0); // 09:00
    x.at(new Date(2026, 10, 23, 9, 31));
    expect(await x.triggers.tick()).toBe(1);
    await x.settle();
    expect(await x.triggers.tick()).toBe(0); // already ran today
    expect(x.svc.runs(s.id)[0]!.trigger).toBe('Scheduled (Weekdays at 09:30)');
    x.at(new Date(2026, 10, 28, 9, 31)); // Saturday
    expect(await x.triggers.tick()).toBe(0);
    x.at(new Date(2026, 10, 24, 12, 0)); // Tuesday, 2.5 hours late (Mac was asleep)
    expect(await x.triggers.tick()).toBe(0);
    x.at(new Date(2026, 10, 25, 11, 0)); // Wednesday, 1.5 hours late → still runs
    expect(await x.triggers.tick()).toBe(1);
  });

  it('never runs unreviewed shortcuts or while automations are paused, and nothing piles up', async () => {
    const x = await setup();
    const s = await x.save({ id: 't1', type: 'interval', enabled: true, minutes: 15 }, {}, false);
    await x.triggers.tick(); // first sight
    x.at(new Date(2026, 10, 23, 9, 20));
    expect(await x.triggers.tick()).toBe(0); // not reviewed
    x.svc.trust(s.id);
    x.triggers.setPaused(true);
    x.at(new Date(2026, 10, 23, 9, 40));
    expect(await x.triggers.tick()).toBe(0);
    x.triggers.setPaused(false);
    expect(await x.triggers.tick()).toBe(0); // the paused occurrence isn't replayed
    x.at(new Date(2026, 10, 23, 9, 56));
    expect(await x.triggers.tick()).toBe(1);
  });

  it('runs when a new matching file finishes arriving, passes its path, and ignores files it writes itself', async () => {
    const x = await setup();
    const dir = path.join(x.t.dir, 'Downloads');
    mkdirSync(dir);
    await x.t.app.settings.update({ workspace: { authorizedDirectories: [dir] } });
    writeFileSync(path.join(dir, 'old.apk'), 'x');
    const s = await x.save(
      { id: 't1', type: 'file', enabled: true, folder: dir, pattern: '*.apk' },
      {
        steps: [
          { id: 'n', type: 'notify', params: { title: 'Ran', message: 'file={{trigger.file}}' } },
          // Writes another .apk into the watched folder — must not start the shortcut again.
          {
            id: 'c',
            type: 'command',
            params: { folder: dir, program: 'cp', args: ['{{trigger.file}}', '{{trigger.file}}.copy.apk'] },
          },
        ],
      },
    );
    expect(await x.triggers.tick()).toBe(0); // existing files are the baseline
    writeFileSync(path.join(dir, 'app-debug.apk'), 'apk');
    writeFileSync(path.join(dir, 'notes.txt'), 'not an apk');
    writeFileSync(path.join(dir, 'big.apk.crdownload'), 'downloading');
    expect(await x.triggers.tick()).toBe(0); // size seen once — wait until it stops changing
    expect(await x.triggers.tick()).toBe(1);
    await x.settle();
    const real = realpathSync(dir);
    expect(x.ran()).toEqual([`file=${path.join(real, 'app-debug.apk')}`]);
    expect(x.svc.runs(s.id)[0]).toMatchObject({ status: 'completed', trigger: 'New file app-debug.apk' });
    expect(await x.triggers.tick()).toBe(0);
    expect(await x.triggers.tick()).toBe(0); // the .copy.apk it wrote is ignored
    expect(x.ran()).toHaveLength(1);
  });

  it('refuses to watch folders FRIDAY may not use', async () => {
    const x = await setup();
    await expect(
      x.save({ id: 't1', type: 'file', enabled: true, folder: '/private/etc', pattern: '*' }),
    ).rejects.toThrow(/isn't allowed to use/);
  });

  it('runs when a branch gets new commits', async () => {
    const x = await setup();
    const dir = path.join(x.t.dir, 'repo');
    mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(dir, 'a.txt'), '1');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'first');
    await x.t.app.settings.update({ workspace: { authorizedDirectories: [dir] } });
    await x.save({
      id: 't1',
      type: 'git',
      enabled: true,
      folder: dir,
      branch: 'main',
      remote: false,
      everyMinutes: 5,
    });
    expect(await x.triggers.tick()).toBe(0); // baseline commit
    writeFileSync(path.join(dir, 'a.txt'), '2');
    git(dir, 'commit', '-qam', 'Fix login crash');
    expect(await x.triggers.tick()).toBe(0); // not time to check yet
    x.at(new Date(2026, 10, 23, 9, 6));
    expect(await x.triggers.tick()).toBe(1);
    await x.settle();
    const sha = git(dir, 'rev-parse', 'HEAD');
    expect(x.ran()[0]).toContain(`commit=${sha.slice(0, 12)}`);
    x.at(new Date(2026, 10, 23, 9, 12));
    expect(await x.triggers.tick()).toBe(0); // no new commits
  });

  it('runs when an app opens (not while it stays open), and caps automatic runs per hour', async () => {
    const x = await setup();
    const s = await x.save({ id: 't1', type: 'app', enabled: true, app: 'Android Studio' });
    const studio = '/Applications/Android Studio.app/Contents/MacOS/studio';
    x.procs(['/usr/sbin/cfprefsd', studio]);
    expect(await x.triggers.tick()).toBe(0); // already open when FRIDAY started
    x.procs([]);
    expect(await x.triggers.tick()).toBe(0);
    x.procs([studio]);
    expect(await x.triggers.tick()).toBe(1);
    await x.settle();
    expect(x.ran()).toEqual(['file= commit= app=Android Studio']);
    expect(await x.triggers.tick()).toBe(0); // still open
    for (let i = 1; i < RUNS_PER_HOUR + 2; i++) {
      x.procs([]);
      await x.triggers.tick();
      x.procs([studio]);
      await x.triggers.tick();
      await x.settle();
    }
    expect(x.svc.runs(s.id, 50).filter((r) => r.trigger)).toHaveLength(RUNS_PER_HOUR);
    expect(x.notes.some(([title]) => title === '⚡ Auto app paused')).toBe(true);
  });

  it('validates triggers when saving', async () => {
    const x = await setup();
    await expect(x.save({ id: 't1', type: 'interval', enabled: true, minutes: 5 })).rejects.toThrow(
      /15 minutes/,
    );
    await expect(
      x.save({ id: 't1', type: 'schedule', enabled: true, time: '25:00', days: [1] }),
    ).rejects.toThrow(/09:30/);
    await expect(x.save({ id: 't1', type: 'app', enabled: true, app: 'rm -rf /;' })).rejects.toThrow(
      /Applications/,
    );
    await expect(
      x.save(
        { id: 't1', type: 'schedule', enabled: true, time: '09:00', days: [1] },
        { folder: '/tmp', inputs: [{ id: 'branch', label: 'Branch', type: 'git_branch', default: '' }] },
      ),
    ).rejects.toThrow(/Give “Branch” a default/);
  });

  it('drafts triggers from a description (for the user to review)', async () => {
    const { createFakeFetch, sseEvents, sseResponse } = await import('./helpers/fakeAnthropic');
    const reply = {
      name: 'Review develop every morning',
      description: 'Reviews new commits on develop',
      category: 'Work',
      folder: '~/code/app',
      icon: 'GitBranch',
      inputs: [],
      steps: [
        {
          id: 's1',
          type: 'ask_claude',
          paramsJson: JSON.stringify({ prompt: 'Review {{trigger.commit}} in {{folder}}' }),
        },
      ],
      triggers: [
        { type: 'schedule', time: '9:30', days: [1, 2, 3, 4, 5, 9] },
        { type: 'git', branch: 'develop' },
        { type: 'interval', minutes: 2 },
      ],
    };
    const { fetch } = createFakeFetch(() =>
      sseResponse(sseEvents([{ type: 'text', text: JSON.stringify(reply) }])),
    );
    const t = await createTestApp({ fetch });
    cleanups.push(t.cleanup);
    const d = await t.app.shortcuts.draft('every weekday morning review new commits on develop');
    expect(d.triggers).toEqual([
      { id: 't1', type: 'schedule', enabled: true, time: '09:00', days: [1, 2, 3, 4, 5] }, // invalid time falls back
      {
        id: 't2',
        type: 'git',
        enabled: true,
        folder: '{{folder}}',
        branch: 'develop',
        remote: true,
        everyMinutes: 10,
      },
      { id: 't3', type: 'interval', enabled: true, minutes: 15 },
    ]);
    expect(d.folder).toMatch(/\/code\/app$/);
  });

  it('the real app keeps its background services running (triggers, daily reports, reminders)', async () => {
    const t = await createTestApp({ scheduler: true });
    cleanups.push(t.cleanup);
    const timer = (o: unknown) => (o as { timer: unknown }).timer;
    expect(timer(t.app.triggers)).not.toBeNull();
    expect(timer(t.app.daily)).not.toBeNull();
    expect(timer(t.app.challenges)).not.toBeNull();
  });
});
