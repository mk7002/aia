import os from 'node:os';
import path from 'node:path';
import type { ClaudeActivity, ClaudeJob, ClaudeJobKind, ClaudeLimits, ClaudeLimitWindow, ClaudeSession } from '@shared/types';
import { FridayError } from '../core/errors';
import { newId, nowIso } from '../core/util';
import { runProcess } from '../tools/processRunner';
import { claudeCodeEnv } from '../providers/claudeCode/cli';
import { mapClaudeCodeError } from '../providers/claudeCode/runner';
import { claudeConfigDir, findTranscript, hostFromEntrypoint, readSessionRegistry, TranscriptTaskTracker } from './claudeTasks';

type Json = Record<string, unknown>;
const STATUSES = ['allowed', 'allowed_warning', 'rejected'] as const;
const status = (v: unknown): ClaudeLimitWindow['status'] => (STATUSES.includes(v as (typeof STATUSES)[number]) ? (v as ClaudeLimitWindow['status']) : null);
const when = (v: unknown): string | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? new Date(v * 1000).toISOString() : null);

/**
 * Normalise Claude Code's `rate_limit_info` (from the anthropic-ratelimit-unified-* headers).
 * `utilization` is a 0–1 fraction of each window; reset times are unix seconds.
 */
export function parseRateLimitInfo(info: Json, observedAt = nowIso()): ClaudeLimits | null {
  const top = status(info.status);
  if (!top) return null;
  const windows = (info.unifiedWindows && typeof info.unifiedWindows === 'object' ? info.unifiedWindows : {}) as Record<string, Json>;
  const win = (w: Json | undefined): ClaudeLimitWindow | null =>
    w && typeof w.utilization === 'number' ? { usedPercent: Math.round(w.utilization * 1000) / 10, resetsAt: when(w.resetsAt), status: status(w.status) } : null;
  const limiting = typeof info.rateLimitType === 'string' ? info.rateLimitType : null;
  // Older CLIs only report the limiting window at the top level.
  const topWindow: ClaudeLimitWindow | null = typeof info.utilization === 'number' ? { usedPercent: Math.round(info.utilization * 1000) / 10, resetsAt: when(info.resetsAt), status: top } : null;
  const session = win(windows.five_hour) ?? (limiting === 'five_hour' ? topWindow : null);
  const weekly = win(windows.seven_day) ?? (limiting === 'seven_day' ? topWindow : null);
  const other = Object.entries(windows)
    .filter(([k]) => k !== 'five_hour' && k !== 'seven_day')
    .flatMap(([name, w]) => {
      const v = win(w);
      return v ? [{ name, ...v }] : [];
    });
  return {
    observedAt,
    status: top,
    limitingWindow: limiting,
    session,
    weekly,
    other,
    extraUsage: info.overageEnabled === true ? 'enabled' : info.overageEnabled === false ? 'disabled' : 'unknown',
  };
}

/** "[[dd-]hh:]mm:ss" → seconds (ps etime). */
export function parseEtime(s: string): number {
  const [d, rest] = s.includes('-') ? s.split('-') : ['0', s];
  const parts = rest!.split(':').map(Number);
  while (parts.length < 3) parts.unshift(0);
  return Number(d) * 86400 + parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
}

interface PsRow {
  pid: number;
  ppid: number;
  cpu: number;
  etime: number;
  args: string;
}

export function parsePs(out: string): PsRow[] {
  return out
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]), etime: parseEtime(m[4]!), args: m[5]! }));
}

const isClaudeCli = (args: string): boolean => path.basename(args.split(/\s+/)[0] ?? '') === 'claude';

/** Which app a session runs in, from its ancestors' command lines. */
export function hostOf(row: PsRow, byPid: Map<number, PsRow>): string {
  let cur = byPid.get(row.ppid);
  for (let i = 0; cur && i < 8; i++, cur = byPid.get(cur.ppid)) {
    const a = cur.args;
    if (/Visual Studio Code|Code Helper|\/code\b/i.test(a)) return 'VS Code';
    if (/Cursor\.app|Cursor Helper/.test(a)) return 'Cursor';
    if (/Claude\.app/.test(a)) return 'Claude app';
    if (/iTerm/.test(a)) return 'iTerm';
    if (/Warp\.app/.test(a)) return 'Warp';
    if (/Ghostty/.test(a)) return 'Ghostty';
    if (/Terminal\.app/.test(a)) return 'Terminal';
    if (/JetBrains|IntelliJ|Android Studio/i.test(a)) return 'JetBrains IDE';
  }
  return 'Terminal';
}

/** Above this CPU share a session is shown as working (thinking/streaming/running tools). */
const WORKING_CPU = 3;

/**
 * Tracks what Claude is doing: FRIDAY's own requests (chats, Quick Ask, routines, memory work),
 * other Claude Code sessions on this Mac, and the subscription usage windows Claude Code reports.
 */
export class ClaudeMonitor {
  private jobs = new Map<string, ClaudeJob>();
  /** Transcript followers per session id (kept between polls so only new lines are read). */
  private trackers = new Map<string, TranscriptTaskTracker>();
  private limits: ClaudeLimits | null;

  constructor(
    private readonly o: {
      emit: (e: { type: 'claude_jobs'; jobs: ClaudeJob[] } | { type: 'claude_limits'; limits: ClaudeLimits }) => void;
      binary: () => Promise<string | null>;
      load: () => ClaudeLimits | null;
      save: (l: ClaudeLimits) => void;
      /** Process id whose Claude children are FRIDAY's own (default: this process). */
      selfPid?: number;
      ps?: () => Promise<string>;
      lsof?: (pids: number[]) => Promise<string>;
      /** Claude Code config dir (default ~/.claude or CLAUDE_CONFIG_DIR). */
      claudeDir?: string;
    },
  ) {
    this.limits = o.load();
  }

  begin(job: { kind: ClaudeJobKind; title: string; conversationId?: string | null; detail?: string | null }): () => void {
    const id = newId();
    this.jobs.set(id, { id, kind: job.kind, title: job.title || 'Working', detail: job.detail ?? null, conversationId: job.conversationId ?? null, startedAt: nowIso() });
    this.emitJobs();
    return () => {
      if (this.jobs.delete(id)) this.emitJobs();
    };
  }

  update(id: string, detail: string): void {
    const j = this.jobs.get(id);
    if (j) {
      j.detail = detail;
      this.emitJobs();
    }
  }

  listJobs(): ClaudeJob[] {
    return [...this.jobs.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  private emitJobs(): void {
    this.o.emit({ type: 'claude_jobs', jobs: this.listJobs() });
  }

  currentLimits(): ClaudeLimits | null {
    return this.limits;
  }

  observeRateLimit(info: Json): void {
    const l = parseRateLimitInfo(info);
    if (!l) return;
    this.limits = l;
    this.o.save(l);
    this.o.emit({ type: 'claude_limits', limits: l });
  }

  /**
   * Ask Claude Code for the current windows with the smallest possible request
   * (Haiku, one turn, no tools, nothing saved). Uses a tiny amount of plan usage.
   */
  async checkLimits(): Promise<ClaudeLimits> {
    const bin = await this.o.binary();
    if (!bin) throw new FridayError('config', 'Claude Code is not installed, so plan limits can’t be read.', { suggestedAction: 'Install Claude Code and sign in with your Claude account (Settings → AI).' });
    const end = this.begin({ kind: 'limits_check', title: 'Checking plan limits' });
    try {
      const r = await runProcess(
        bin,
        ['-p', 'Reply with exactly: OK', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--setting-sources', 'user', '--disable-slash-commands', '--no-session-persistence', '--max-turns', '1', '--model', 'haiku'],
        { cwd: os.tmpdir(), timeoutMs: 90_000, env: claudeCodeEnv() },
      );
      let info: Json | null = null;
      let resultText = '';
      for (const line of r.stdout.split('\n')) {
        try {
          const m = JSON.parse(line) as Json;
          if (m.type === 'rate_limit_event' && m.rate_limit_info) info = m.rate_limit_info as Json;
          if (m.type === 'result') resultText = String(m.result ?? '');
        } catch {
          /* not JSON */
        }
      }
      if (info) {
        this.observeRateLimit(info);
        if (this.limits) return this.limits;
      }
      if (r.exitCode !== 0) throw mapClaudeCodeError(resultText || r.stderr.trim() || `exit code ${r.exitCode}`, null);
      throw new FridayError('provider', 'Claude Code didn’t report plan limits. This happens when it is signed in with an API key instead of a Claude subscription, or with an older Claude Code.', {
        suggestedAction: 'Run `claude update`, and sign in with your Claude account (`claude auth login`).',
      });
    } finally {
      end();
    }
  }

  /** Claude Code sessions on this Mac that FRIDAY did not start. */
  async sessions(): Promise<ClaudeSession[]> {
    const ps = this.o.ps ?? (async () => (await runProcess('/bin/ps', ['-axww', '-o', 'pid=,ppid=,pcpu=,etime=,args='], { cwd: os.tmpdir(), timeoutMs: 5000, maxOutputChars: 4_000_000 })).stdout);
    const rows = parsePs(await ps());
    const byPid = new Map(rows.map((r) => [r.pid, r]));
    const self = this.o.selfPid ?? process.pid;
    const mine = (r: PsRow) => {
      let cur: PsRow | undefined = r;
      for (let i = 0; cur && i < 4; i++, cur = byPid.get(cur.ppid)) if (cur.ppid === self) return true;
      return false;
    };
    const found = rows.filter((r) => isClaudeCli(r.args) && !/\s(auth|--version|update|mcp)\b/.test(r.args) && !mine(r));
    if (!found.length) return [];
    const cwds = new Map<number, string>();
    try {
      const lsof = this.o.lsof ?? (async (pids: number[]) => (await runProcess('/usr/sbin/lsof', ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fpn'], { cwd: os.tmpdir(), timeoutMs: 5000 })).stdout);
      let pid = 0;
      for (const l of (await lsof(found.map((r) => r.pid))).split('\n')) {
        if (l.startsWith('p')) pid = Number(l.slice(1));
        else if (l.startsWith('n') && pid) cwds.set(pid, l.slice(1));
      }
    } catch {
      /* cwd is optional */
    }
    const dir = this.o.claudeDir ?? claudeConfigDir();
    const registry = await readSessionRegistry(dir);
    const children = (pid: number) => {
      let n = 0;
      const stack = [pid];
      while (stack.length) {
        const p = stack.pop()!;
        for (const r of rows) {
          if (r.ppid !== p) continue;
          n++;
          stack.push(r.pid);
        }
      }
      return n;
    };
    const seen = new Set<string>();
    const sessions: ClaudeSession[] = [];
    for (const r of found) {
      const reg = registry.get(r.pid) ?? null;
      const cwd = cwds.get(r.pid) ?? reg?.cwd ?? null;
      let tasks: ClaudeSession['tasks'] = [];
      if (reg?.sessionId) {
        seen.add(reg.sessionId);
        let tracker = this.trackers.get(reg.sessionId);
        if (!tracker) {
          const file = await findTranscript(reg.sessionId, reg.cwd, dir);
          if (file) this.trackers.set(reg.sessionId, (tracker = new TranscriptTaskTracker(file)));
        }
        if (tracker) {
          await tracker.update().catch(() => undefined);
          tasks = await tracker.list({ alive: true });
        }
      }
      const fromClaude = reg?.status === 'busy' || reg?.status === 'idle';
      sessions.push({
        pid: r.pid,
        sessionId: reg?.sessionId ?? null,
        name: reg?.name ?? null,
        host: hostFromEntrypoint(reg?.entrypoint ?? null) ?? hostOf(r, byPid),
        cwd,
        project: cwd ? path.basename(cwd) : null,
        state: fromClaude ? (reg!.status === 'busy' ? 'working' : 'idle') : r.cpu >= WORKING_CPU ? 'working' : 'idle',
        stateSource: fromClaude ? 'claude' : 'cpu',
        cpuPercent: r.cpu,
        runningSeconds: r.etime,
        childProcesses: children(r.pid),
        tasks,
      });
    }
    for (const id of this.trackers.keys()) if (!seen.has(id)) this.trackers.delete(id);
    return sessions.sort((a, b) => Number(b.state === 'working') - Number(a.state === 'working') || a.runningSeconds - b.runningSeconds);
  }

  async activity(): Promise<ClaudeActivity> {
    return { jobs: this.listJobs(), sessions: await this.sessions().catch(() => []), limits: this.limits };
  }
}
