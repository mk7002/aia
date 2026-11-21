import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describeTrigger, type Shortcut, type ShortcutTrigger } from '@shared/shortcuts';
import { runProcess, sanitizedEnv } from '../tools/processRunner';
import type { FridayApp } from '../services/app';
import { globToRegExp } from './shortcutService';

/**
 * Runs reviewed shortcuts automatically: at a time, every N minutes, when a new file lands in a
 * folder, when a branch gets new commits, or when an app opens.
 *
 * Safety:
 * - only shortcuts the user reviewed ("trusted") ever run, with FRIDAY's normal step limits;
 * - at most RUNS_PER_HOUR automatic runs per shortcut, and never two at once;
 * - files that appear while the shortcut itself is running don't trigger it (no loops);
 * - folders must be ones FRIDAY may use; automations can be paused for everything at once.
 */

const TICK_MS = 15_000;
export const RUNS_PER_HOUR = 10;
/** A missed time (FRIDAY closed or asleep) still runs if it is at most this late. */
const GRACE_MINUTES = 120;
const PARTIAL_DOWNLOAD = /\.(crdownload|download|part|partial|tmp)$/i;

interface Persisted {
  /** schedule: last "YYYY-MM-DD HH:MM" it ran for; interval: last run time (ms). */
  last?: string | number;
  /** file: names already seen. */
  known?: string[];
  /** git: last commit seen. */
  sha?: string;
  /** git: last check time (ms). */
  checkedAt?: number;
}

export interface TriggerDeps {
  now?: () => Date;
  /** Command lines of running processes (`ps -axo comm=`). */
  processes?: () => Promise<string[]>;
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isoDay = (d: Date) => ((d.getDay() + 6) % 7) + 1;

export class TriggerService {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private state: Record<string, Persisted>;
  /** file: name → size seen last tick (fires once the size stops changing). */
  private pending = new Map<string, Map<string, number>>();
  private appsRunning = new Map<string, boolean>();
  private recent = new Map<string, number[]>();
  private limited = new Set<string>();

  constructor(
    private readonly app: FridayApp,
    private readonly deps: TriggerDeps = {},
  ) {
    this.state = (app.kv.get<Record<string, Persisted>>('shortcuts:triggerState') ?? {}) as Record<
      string,
      Persisted
    >;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  get paused(): boolean {
    return this.app.kv.get<boolean>('shortcuts:automationsPaused') === true;
  }

  setPaused(paused: boolean): void {
    this.app.kv.set('shortcuts:automationsPaused', paused);
    this.app.logger.info(
      'system',
      'shortcut.automations',
      paused ? 'Paused all shortcut automations' : 'Resumed shortcut automations',
    );
  }

  start(): void {
    this.stop();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Check every trigger once; returns the runs it started. */
  async tick(): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    let started = 0;
    try {
      const shortcuts = this.app.shortcuts.list().filter((s) => s.triggers?.some((t) => t.enabled));
      const live = new Set(Object.keys(this.state));
      const used = new Set<string>();
      let processes: string[] | null = null;
      for (const s of shortcuts) {
        for (const t of s.triggers!) {
          const key = `${s.id}:${t.id}`;
          used.add(key);
          if (!t.enabled) continue;
          try {
            if (t.type === 'app' && processes === null) processes = await this.processes();
            const hits = await this.check(s, t, key, processes ?? []);
            // While paused or not yet reviewed, triggers keep watching (so nothing piles up) but don't run.
            for (const h of hits) if (!this.paused && s.trusted && this.fire(s, t, h)) started++;
          } catch (err) {
            this.app.logger.warn(
              'system',
              'shortcut.trigger.error',
              `Trigger “${describeTrigger(t, s.folder)}” of “${s.name}” failed: ${(err as Error).message}`,
            );
          }
        }
      }
      for (const k of live) if (!used.has(k)) delete this.state[k];
      this.app.kv.set('shortcuts:triggerState', this.state);
    } finally {
      this.ticking = false;
    }
    return started;
  }

  private resolveFolder(s: Shortcut, f: string): string {
    const raw = f.replace('{{folder}}', s.folder ?? '').replace(/^~(?=\/|$)/, os.homedir());
    return path.resolve(raw);
  }

  private running(s: Shortcut): boolean {
    return this.app.shortcuts.activeRuns().some((r) => r.shortcutId === s.id);
  }

  /** What happened since the last check: one entry per run to start. */
  private async check(
    s: Shortcut,
    t: ShortcutTrigger,
    key: string,
    processes: string[],
  ): Promise<Array<{ label: string; vars: Record<string, string> }>> {
    const st = (this.state[key] ??= {});
    const now = this.now();
    switch (t.type) {
      case 'schedule': {
        const [h, m] = t.time.split(':').map(Number) as [number, number];
        const at = h * 60 + m;
        const minutes = now.getHours() * 60 + now.getMinutes();
        const id = `${dayKey(now)} ${t.time}`;
        if (!t.days.includes(isoDay(now)) || minutes < at || st.last === id) return [];
        st.last = id;
        return minutes - at <= GRACE_MINUTES
          ? [{ label: `Scheduled (${describeTrigger(t)})`, vars: {} }]
          : [];
      }
      case 'interval': {
        const last = typeof st.last === 'number' ? st.last : null;
        if (last === null) {
          st.last = now.getTime(); // first sight: start counting from now
          return [];
        }
        if (now.getTime() - last < t.minutes * 60_000) return [];
        st.last = now.getTime();
        return [{ label: describeTrigger(t), vars: {} }];
      }
      case 'file': {
        const dir = this.resolveFolder(s, t.folder);
        const real = await fs.realpath(dir).catch(() => null);
        if (!real || !this.app.pathGuard.isAuthorized(real))
          throw new Error(`FRIDAY can't watch ${dir} (missing or not allowed)`);
        const match = globToRegExp(t.pattern || '*');
        const entries = await fs.readdir(real, { withFileTypes: true });
        const files = entries
          .filter(
            (e) =>
              e.isFile() && !e.name.startsWith('.') && !PARTIAL_DOWNLOAD.test(e.name) && match.test(e.name),
          )
          .map((e) => e.name);
        if (!st.known) {
          st.known = files.slice(-2000); // first sight: only files added from now on count
          return [];
        }
        const known = new Set(st.known);
        const pend = this.pending.get(key) ?? new Map<string, number>();
        this.pending.set(key, pend);
        // Files the shortcut writes into its own watched folder must not start it again:
        // anything created while one of its recent runs was going on is skipped.
        const own = this.app.shortcuts.runs(s.id, 5).map((r) => [Date.parse(r.startedAt) - 1000, r.finishedAt ? Date.parse(r.finishedAt) + 5000 : Infinity] as const);
        const out: Array<{ label: string; vars: Record<string, string> }> = [];
        for (const name of files) {
          if (known.has(name)) continue;
          const stat = await fs.stat(path.join(real, name)).catch(() => null);
          if (!stat) continue;
          const born = stat.birthtimeMs || stat.mtimeMs;
          if (own.some(([a, b]) => born >= a && born <= b)) {
            known.add(name);
            pend.delete(name);
            continue;
          }
          const size = stat.size;
          if (pend.get(name) !== size) {
            pend.set(name, size); // still being written? wait until the size stops changing
            continue;
          }
          pend.delete(name);
          known.add(name);
          if (out.length < 3)
            out.push({ label: `New file ${name}`, vars: { file: path.join(real, name), name } });
        }
        for (const n of pend.keys()) if (!files.includes(n)) pend.delete(n);
        st.known = [...known].filter((n) => files.includes(n)).slice(-2000);
        return out;
      }
      case 'git': {
        if (st.checkedAt && now.getTime() - st.checkedAt < t.everyMinutes * 60_000) return [];
        st.checkedAt = now.getTime();
        const dir = this.resolveFolder(s, t.folder);
        const real = await fs.realpath(dir).catch(() => null);
        if (!real || !this.app.pathGuard.isAuthorized(real))
          throw new Error(`FRIDAY can't use ${dir} (missing or not allowed)`);
        const git = (args: string[], timeoutMs = 20_000) =>
          runProcess('git', args, {
            cwd: real,
            timeoutMs,
            maxOutputChars: 20_000,
            env: sanitizedEnv({ GIT_TERMINAL_PROMPT: '0' }),
          });
        if (t.remote) {
          const f = await git(['fetch', '--quiet', 'origin', t.branch], 60_000);
          if (f.exitCode !== 0)
            throw new Error(`git fetch failed: ${(f.stderr || f.spawnError || '').trim().slice(0, 200)}`);
        }
        const ref = t.remote ? `refs/remotes/origin/${t.branch}` : `refs/heads/${t.branch}`;
        const r = await git(['rev-parse', '--verify', '--quiet', ref]);
        const sha = r.stdout.trim();
        if (r.exitCode !== 0 || !/^[0-9a-f]{7,64}$/.test(sha))
          throw new Error(`no branch ${t.remote ? `origin/${t.branch}` : t.branch}`);
        const before = st.sha;
        st.sha = sha;
        if (!before || before === sha) return [];
        const msg = (await git(['log', '-1', '--format=%s', sha])).stdout.trim().slice(0, 300);
        return [
          {
            label: `New commits on ${t.remote ? 'origin/' : ''}${t.branch} (${sha.slice(0, 7)})`,
            vars: { branch: t.branch, commit: sha.slice(0, 12), message: msg },
          },
        ];
      }
      case 'app': {
        const needle = `/${t.app.toLowerCase()}.app/`;
        const isRunning = processes.some(
          (p) => p.toLowerCase().includes(needle) || path.basename(p).toLowerCase() === t.app.toLowerCase(),
        );
        const was = this.appsRunning.get(key);
        this.appsRunning.set(key, isRunning);
        // First check only records whether it's open; it runs when it goes from closed to open.
        return was === false && isRunning ? [{ label: `${t.app} opened`, vars: { app: t.app } }] : [];
      }
    }
  }

  private async processes(): Promise<string[]> {
    if (this.deps.processes) return this.deps.processes();
    const r = await runProcess('/bin/ps', ['-axo', 'comm='], {
      cwd: os.tmpdir(),
      timeoutMs: 5000,
      maxOutputChars: 2_000_000,
    });
    return r.stdout
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
  }

  private fire(
    s: Shortcut,
    t: ShortcutTrigger,
    hit: { label: string; vars: Record<string, string> },
  ): boolean {
    if (this.running(s)) {
      this.app.logger.info(
        'system',
        'shortcut.trigger.skipped',
        `“${s.name}” is still running; skipped: ${hit.label}`,
      );
      return false;
    }
    const nowMs = this.now().getTime();
    const times = (this.recent.get(s.id) ?? []).filter((x) => nowMs - x < 3_600_000);
    if (times.length >= RUNS_PER_HOUR) {
      if (!this.limited.has(s.id)) {
        this.limited.add(s.id);
        this.app.notifyUser(
          `⚡ ${s.name} paused`,
          `It was started ${RUNS_PER_HOUR} times in the last hour, so automatic runs are held for now. Check its triggers.`,
          { route: 'shortcuts', id: s.id },
        );
      }
      this.app.logger.warn(
        'system',
        'shortcut.trigger.limited',
        `“${s.name}” hit ${RUNS_PER_HOUR} automatic runs/hour; skipped: ${hit.label}`,
      );
      return false;
    }
    this.limited.delete(s.id);
    try {
      this.app.shortcuts.start(s.id, {}, hit);
      times.push(nowMs);
      this.recent.set(s.id, times);
      this.app.logger.info(
        'system',
        'shortcut.triggered',
        `Started “${s.name}” automatically: ${hit.label}`,
        { trigger: t.type },
      );
      return true;
    } catch (err) {
      this.app.notifyUser(`⚡ ${s.name} couldn't start`, (err as Error).message, {
        route: 'shortcuts',
        id: s.id,
      });
      return false;
    }
  }
}
