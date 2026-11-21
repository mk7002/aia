import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, ClaudeLimits } from '../src/shared/types';
import { MemoryCredentialStore } from '../src/main/credentials/credentialStore';
import { FridayApp } from '../src/main/services/app';
import { ClaudeMonitor, hostOf, parseEtime, parsePs, parseRateLimitInfo } from '../src/main/jarvis/claudeMonitor';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { tempDir } from './helpers/env';
import { waitFor } from './helpers/app';

const FAKE = path.join(__dirname, 'helpers', 'fake-claude.cjs');
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  delete process.env.CLAUDE_CONFIG_DIR;
});

/** Captured verbatim from Claude Code 2.1.316 on a Pro account. */
const REAL = {
  status: 'allowed_warning',
  resetsAt: 1795212600,
  rateLimitType: 'five_hour',
  utilization: 0.92,
  overageStatus: 'rejected',
  overageDisabledReason: 'org_level_disabled',
  isUsingOverage: false,
  surpassedThreshold: 0.9,
  unifiedWindows: {
    five_hour: { utilization: 0.92, resetsAt: 1795212600, status: 'allowed_warning', surpassedThreshold: 0.9 },
    seven_day: { utilization: 0.31, resetsAt: 1795240800, status: 'allowed' },
  },
  overageEnabled: false,
};

describe('plan limits parsing', () => {
  it('normalises the real rate_limit_info payload', () => {
    const l = parseRateLimitInfo(REAL, '2026-11-21T00:00:00.000Z')!;
    expect(l).toEqual({
      observedAt: '2026-11-21T00:00:00.000Z',
      status: 'allowed_warning',
      limitingWindow: 'five_hour',
      session: { usedPercent: 92, resetsAt: new Date(1795212600 * 1000).toISOString(), status: 'allowed_warning' },
      weekly: { usedPercent: 31, resetsAt: new Date(1795240800 * 1000).toISOString(), status: 'allowed' },
      other: [],
      extraUsage: 'disabled',
    });
  });

  it('falls back to the top-level window, keeps extra windows, rejects junk', () => {
    const l = parseRateLimitInfo({ status: 'rejected', rateLimitType: 'seven_day', utilization: 1.04, resetsAt: 1900000000, unifiedWindows: { seven_day_opus: { utilization: 0.5, resetsAt: 1900000000 } } })!;
    expect(l.session).toBeNull();
    expect(l.weekly).toMatchObject({ usedPercent: 104, status: 'rejected' });
    expect(l.other).toEqual([{ name: 'seven_day_opus', usedPercent: 50, resetsAt: new Date(1900000000 * 1000).toISOString(), status: null }]);
    expect(l.extraUsage).toBe('unknown');
    expect(parseRateLimitInfo({ status: 'weird' })).toBeNull();
  });
});

describe('Claude sessions on this Mac', () => {
  const PS = [
    '  100     1   0.0 10-02:03:04 /Applications/Visual Studio Code.app/Contents/MacOS/Electron',
    '  200   100   0.5    02:03:04 /Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin) --type=utility',
    '  300   200  23.4    01:10:00 /Users/me/.vscode/extensions/anthropic.claude-code-2.1.316/resources/native-binary/claude --output-format stream-json --input-format stream-json',
    '  400     1   0.0    05:00:00 /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
    '  410   400   0.0    04:59:00 -zsh',
    '  420   410   0.4       12:01 claude',
    '  500  9999   9.0       00:05 /Users/me/.local/bin/claude -p hi --output-format stream-json',
    '  510   420   0.0       00:01 claude mcp serve',
    '  600     1   1.0       00:10 /usr/bin/python3 claude.py',
  ].join('\n');

  it('parses ps output and elapsed times', () => {
    expect(parseEtime('10-02:03:04')).toBe(10 * 86400 + 2 * 3600 + 3 * 60 + 4);
    expect(parseEtime('12:01')).toBe(721);
    const rows = parsePs(PS);
    expect(rows).toHaveLength(9);
    const byPid = new Map(rows.map((r) => [r.pid, r]));
    expect(hostOf(byPid.get(300)!, byPid)).toBe('VS Code');
    expect(hostOf(byPid.get(420)!, byPid)).toBe('Terminal');
  });

  it('lists other sessions with host, project and working/idle state, excluding FRIDAY’s own', async () => {
    const m = new ClaudeMonitor({
      emit: () => {},
      binary: async () => null,
      load: () => null,
      save: () => {},
      selfPid: 9999,
      claudeDir: '/nonexistent-claude-dir',
      ps: async () => PS,
      lsof: async (pids) => {
        expect(pids.sort()).toEqual([300, 420]);
        return 'p300\nfcwd\nn/Users/me/work/friday\np420\nfcwd\nn/Users/me/work/chess\n';
      },
    });
    const got = await m.sessions();
    expect(got.map(({ pid, host, cwd, project, state, stateSource, cpuPercent, runningSeconds, childProcesses, tasks }) => ({ pid, host, cwd, project, state, stateSource, cpuPercent, runningSeconds, childProcesses, tasks }))).toEqual([
      { pid: 300, host: 'VS Code', cwd: '/Users/me/work/friday', project: 'friday', state: 'working', stateSource: 'cpu', cpuPercent: 23.4, runningSeconds: 4200, childProcesses: 0, tasks: [] },
      { pid: 420, host: 'Terminal', cwd: '/Users/me/work/chess', project: 'chess', state: 'idle', stateSource: 'cpu', cpuPercent: 0.4, runningSeconds: 721, childProcesses: 1, tasks: [] },
    ]);
  });

  it('works on the real process table', async () => {
    const m = new ClaudeMonitor({ emit: () => {}, binary: async () => null, load: () => null, save: () => {} });
    const s = await m.sessions();
    for (const x of s) expect(x.pid).toBeGreaterThan(0);
  });
});

describe('FRIDAY Claude jobs and limits', () => {
  async function ccApp(configDir?: string) {
    const d = tempDir('friday-mon-');
    if (configDir) process.env.CLAUDE_CONFIG_DIR = configDir;
    const events: AgentEvent[] = [];
    const app = await FridayApp.create({ dataDir: path.join(d.dir, 'FRIDAY'), appVersion: 'test', credentials: new MemoryCredentialStore(), emit: (e) => events.push(e), claudeCodeBinary: FAKE, fileLogging: false, scheduler: false });
    await app.settings.update({ ai: { provider: 'claude-code' } });
    cleanups.push(async () => {
      await app.close();
      d.cleanup();
    });
    return { app, events };
  }

  it('tracks a chat as a job while it runs and records limits Claude Code reports', async () => {
    const { app, events } = await ccApp();
    const conv = app.conversations.create('Plan my week');
    const { done } = await app.engine.send({ conversationId: conv.id, text: 'hello' });
    await done;
    const jobEvents = events.filter((e): e is Extract<AgentEvent, { type: 'claude_jobs' }> => e.type === 'claude_jobs');
    expect(jobEvents[0]!.jobs).toEqual([expect.objectContaining({ kind: 'chat', title: 'Plan my week', conversationId: conv.id })]);
    expect(jobEvents.at(-1)!.jobs).toEqual([]);
    const lim = events.find((e): e is Extract<AgentEvent, { type: 'claude_limits' }> => e.type === 'claude_limits')!.limits;
    expect(lim.session?.usedPercent).toBe(61);
    expect(lim.weekly?.usedPercent).toBe(25);
    // Persisted for the next launch.
    expect(app.kv.get<ClaudeLimits>('claude:limits')?.session?.usedPercent).toBe(61);
  });

  it('labels Quick Ask and routine runs', async () => {
    const { app, events } = await ccApp();
    for (const title of ['Quick Ask', '⏰ Morning summary']) {
      const c = app.conversations.create(title);
      await (await app.engine.send({ conversationId: c.id, text: 'status report please' })).done;
    }
    const kinds = events.flatMap((e) => (e.type === 'claude_jobs' ? e.jobs.map((j) => [j.kind, j.title]) : []));
    expect(kinds).toContainEqual(['quick_ask', 'Status report please']);
    expect(kinds).toContainEqual(['routine', '⏰ Morning summary']);
  });

  it('checks limits on demand through IPC, with a clear error when none are reported', async () => {
    const { app } = await ccApp();
    const h = createHandlers(app, {} as ShellDeps);
    const r = await dispatch(h, app.logger, 'claude:checkLimits', undefined);
    expect(r.ok).toBe(true);
    expect((r as { data: ClaudeLimits }).data).toMatchObject({ session: { usedPercent: 42 }, weekly: { usedPercent: 18 } });
    const act = await dispatch(h, app.logger, 'claude:activity', undefined);
    expect(act.ok && (act.data as { limits: ClaudeLimits }).limits.session?.usedPercent).toBe(42);
    expect(app.monitor.listJobs()).toEqual([]);

    process.env.CLAUDE_CONFIG_DIR = '/tmp/no-limits';
    const bad = await dispatch(h, app.logger, 'claude:checkLimits', undefined);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.error.message).toMatch(/didn’t report plan limits/);
  });

  it('shows memory distillation as a job', async () => {
    const { app, events } = await ccApp();
    const c = app.conversations.importConversation({ source: 'claude.ai', externalId: 'x', title: 'Old chat about pnpm', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', messages: [{ role: 'user', text: 'I use pnpm', createdAt: '2026-01-01T00:00:00Z' }, { role: 'assistant', text: 'ok', createdAt: '2026-01-01T00:00:01Z' }] });
    expect(c).not.toBeNull();
    await app.imports.distill(1);
    await waitFor(() => events.some((e) => e.type === 'claude_jobs' && e.jobs.some((j) => j.kind === 'memory')));
    expect(app.monitor.listJobs()).toEqual([]);
  });
});
