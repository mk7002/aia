import { useEffect, useState } from 'react';
import { ai } from '../lib/assistant';
import {
  Activity,
  Bot,
  Brain,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleSlash,
  CircleX,
  Cpu,
  Gauge as GaugeIcon,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Terminal,
  Timer,
  Zap,
} from 'lucide-react';
import type {
  ClaudeBackgroundTask,
  ClaudeJob,
  ClaudeLimitWindow,
  ClaudeLimits,
  ClaudeSession,
} from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { Badge, Button, Card, cx, StatusDot } from './ui';
import { RingMeter } from './charts';

const POLL_MS = 5000;

/** Poll other Claude Code sessions while the window is visible (FRIDAY's own jobs arrive as events). */
export function useClaudeActivityPolling(): void {
  const refresh = useApp((s) => s.refreshClaude);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [refresh]);
}

export const leftPercent = (w: ClaudeLimitWindow | null): number | null =>
  w ? Math.max(0, Math.round(100 - w.usedPercent)) : null;

export function resetLabel(iso: string | null): string {
  if (!iso) return '';
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return 'resetting now';
  const h = Math.floor(ms / 3_600_000);
  const m = Math.round((ms % 3_600_000) / 60_000);
  if (h >= 24)
    return `resets ${new Date(iso).toLocaleDateString(undefined, { weekday: 'short' })} ${new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  return `resets in ${h ? `${h}h ` : ''}${m}m`;
}

/** Background tasks running across all Claude Code sessions. */
export const runningTasks = (sessions: ClaudeSession[]): number =>
  sessions.reduce((n, s) => n + s.tasks.filter((t) => t.status === 'running').length, 0);

const tone = (left: number | null) =>
  left === null ? 'neutral' : left <= 10 ? 'danger' : left <= 25 ? 'warning' : 'accent';
const barColor = {
  neutral: 'bg-faint',
  accent: 'bg-accent',
  warning: 'bg-warning',
  danger: 'bg-danger',
} as const;

function Bar({ label, w, compact }: { label: string; w: ClaudeLimitWindow | null; compact?: boolean }) {
  const left = leftPercent(w);
  const t = tone(left);
  return (
    <div data-testid={`limit-${label}`}>
      <div
        className={cx(
          'flex items-baseline justify-between gap-2',
          compact ? 'text-[0.72em]' : 'text-[0.84em]',
        )}
      >
        <span className="text-muted">{label}</span>
        <span
          className={cx(
            'tabular-nums',
            t === 'danger' ? 'text-danger' : t === 'warning' ? 'text-warning' : 'text-fg',
          )}
        >
          {left === null ? '—' : `${left}% left`}
        </span>
      </div>
      <div className={cx('mt-1 overflow-hidden rounded-full bg-surface-3', compact ? 'h-1' : 'h-2')}>
        <div
          className={cx('h-full rounded-full transition-[width] duration-700', barColor[t])}
          style={{ width: `${left ?? 0}%` }}
        />
      </div>
      {!compact && w?.resetsAt && (
        <div className="mt-1 text-[0.76em] text-faint">{resetLabel(w.resetsAt)}</div>
      )}
    </div>
  );
}

/** Sidebar footer: live count of Claude instances working and plan headroom. Click for details. */
export function ClaudePulse({ collapsed }: { collapsed: boolean }) {
  useClaudeActivityPolling();
  const { claude, navigate } = useApp();
  const working = claude.jobs.length + claude.sessions.filter((s) => s.state === 'working').length;
  const total = claude.jobs.length + claude.sessions.length;
  const bg = runningTasks(claude.sessions);
  const l = claude.limits;
  return (
    <button
      type="button"
      onClick={() => navigate({ name: 'usage' })}
      data-testid="claude-pulse"
      title={`${working} Claude instance${working === 1 ? '' : 's'} working, ${bg} background task${bg === 1 ? '' : 's'}`}
      className={cx(
        'block rounded-xl text-left transition-colors hover:bg-surface-3/60',
        collapsed ? 'mx-auto grid h-10 w-10 place-items-center' : 'w-full p-2',
      )}
    >
      {collapsed ? (
        <span className="relative">
          <Zap className={cx('size-4', working ? 'text-accent' : 'text-faint')} />
          {working + bg > 0 && (
            <span className="absolute -right-2 -top-2 grid size-4 place-items-center rounded-full bg-accent text-[0.6em] font-bold text-accent-contrast">
              {working + bg}
            </span>
          )}
        </span>
      ) : (
        <>
          <div className="flex items-center gap-2 text-[0.8em]">
            <span className="icon-tile size-6 shrink-0">
              <Zap className="size-3.5" />
            </span>
            <span className="flex-1 font-medium text-fg">
              {working ? `Claude × ${working} working` : 'Claude idle'}
            </span>
            {working > 0 && <StatusDot tone="accent" pulse />}
            {total > working && <span className="text-[0.9em] text-faint">{total - working} idle</span>}
          </div>
          {bg > 0 && (
            <div
              className="mt-1 flex items-center gap-1.5 pl-8 text-[0.74em] text-muted"
              data-testid="pulse-background"
            >
              <Cpu className="size-3 text-accent" />
              {bg} background task{bg === 1 ? '' : 's'} running
            </div>
          )}
          {l ? (
            <div className="mt-2.5 grid grid-cols-2 gap-3">
              <Bar compact label="Session" w={l.session} />
              <Bar compact label="Week" w={l.weekly} />
            </div>
          ) : (
            <div className="mt-1.5 pl-8 text-[0.72em] text-faint">Plan limits: check in Usage</div>
          )}
        </>
      )}
    </button>
  );
}

const JOB_ICON: Record<ClaudeJob['kind'], typeof Bot> = {
  chat: MessageSquare,
  quick_ask: Zap,
  routine: Timer,
  memory: Brain,
  limits_check: GaugeIcon,
};
const JOB_LABEL: Record<ClaudeJob['kind'], string> = {
  chat: 'Chat',
  quick_ask: 'Quick Ask',
  routine: 'Routine',
  memory: 'Memory',
  limits_check: 'Limits check',
};

function since(iso: string | number): string {
  const s = Math.max(0, Math.round(typeof iso === 'number' ? iso : (Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d`;
}

function LimitsCard({ limits }: { limits: ClaudeLimits | null }) {
  const { toast, settings } = useApp();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try {
      await call('claude:checkLimits');
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const rejected = limits?.status === 'rejected';
  return (
    <Card
      className="col-span-12 xl:col-span-5"
      title={
        <span className="flex items-center gap-2">
          <GaugeIcon className="size-4 text-accent" />
          Claude plan limits
        </span>
      }
      actions={
        <Button
          size="sm"
          icon={<RefreshCw className="size-3.5" />}
          loading={busy}
          onClick={() => void check()}
        >
          Check now
        </Button>
      }
    >
      {!limits ? (
        <>
          <div className="flex justify-around py-1 opacity-60">
            <RingMeter left={null} label="Session" sub="5-hour window" />
            <RingMeter left={null} label="This week" sub="all models" />
          </div>
          <p className="mt-4 text-[0.84em] text-muted">
            No reading yet. Limits update automatically whenever{' '}
            {settings?.ai.provider === 'claude-code' ? `${ai()} talks to Claude` : `${ai()} uses Claude Code`},
            or press <span className="text-fg">Check now</span> (sends one tiny Haiku request).
          </p>
        </>
      ) : (
        <>
          {rejected && (
            <div className="mb-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-[0.86em] text-danger">
              Limit reached — Claude requests are paused until the window resets.
            </div>
          )}
          <div className="flex flex-wrap items-start justify-around gap-6 py-1">
            <RingMeter
              left={leftPercent(limits.session)}
              label="Session"
              sub={limits.session?.resetsAt ? resetLabel(limits.session.resetsAt) : '5-hour window'}
            />
            <RingMeter
              left={leftPercent(limits.weekly)}
              label="This week"
              sub={limits.weekly?.resetsAt ? resetLabel(limits.weekly.resetsAt) : 'all models'}
            />
            {limits.other.map((o) => (
              <RingMeter
                key={o.name}
                left={leftPercent(o)}
                label={o.name.replace('seven_day_', 'Week · ').replace(/_/g, ' ')}
                sub={resetLabel(o.resetsAt)}
              />
            ))}
          </div>
          <p className="mt-4 text-[0.78em] text-faint">
            Claude reports plan usage as a share of each window, not as a token count. Limits are shared by
            claude.ai, the Claude app, Claude Code and FRIDAY. Extra usage: {limits.extraUsage}. Last reading{' '}
            {since(limits.observedAt)} ago.
          </p>
        </>
      )}
    </Card>
  );
}

/** “Claude right now”: plan headroom plus every Claude instance at work. */
export function ClaudeNow() {
  useClaudeActivityPolling();
  const { claude, navigate, loadMessages } = useApp();
  const working = claude.jobs.length + claude.sessions.filter((s) => s.state === 'working').length;
  return (
    <div className="grid grid-cols-12 gap-4" data-testid="claude-now">
      <LimitsCard limits={claude.limits} />
      <Card
        className="col-span-12 xl:col-span-7"
        title={
          <span className="flex items-center gap-2">
            <Activity className="size-4 text-accent" />
            Claude instances
            <Badge tone={working ? 'accent' : 'neutral'}>{working} working</Badge>
            {runningTasks(claude.sessions) > 0 && (
              <Badge tone="info">{runningTasks(claude.sessions)} background</Badge>
            )}
          </span>
        }
      >
        <div className="hud-label mb-2">Running in {ai()}</div>
        {claude.jobs.length === 0 ? (
          <p className="mb-4 text-[0.86em] text-faint">Nothing right now.</p>
        ) : (
          <ul className="mb-4 space-y-1.5">
            {claude.jobs.map((j) => {
              const Icon = JOB_ICON[j.kind];
              return (
                <li
                  key={j.id}
                  className="anim-rise flex items-center gap-3 rounded-lg border border-accent/25 bg-accent/[0.05] px-3 py-2 text-[0.86em]"
                >
                  <StatusDot tone="accent" pulse />
                  <Icon className="size-4 text-accent" />
                  <span className="w-24 shrink-0 text-muted">{JOB_LABEL[j.kind]}</span>
                  <button
                    type="button"
                    disabled={!j.conversationId}
                    onClick={() =>
                      j.conversationId &&
                      (void loadMessages(j.conversationId),
                      navigate({ name: 'chat', conversationId: j.conversationId }))
                    }
                    className="min-w-0 flex-1 truncate text-left text-fg enabled:hover:underline"
                  >
                    {j.title}
                    {j.detail ? <span className="text-faint"> · {j.detail}</span> : null}
                  </button>
                  <span className="shrink-0 tabular-nums text-faint">{since(j.startedAt)}</span>
                </li>
              );
            })}
          </ul>
        )}
        <div className="hud-label mb-2">Claude Code on this Mac</div>
        {claude.sessions.length === 0 ? (
          <p className="text-[0.86em] text-faint">No other Claude Code sessions running.</p>
        ) : (
          <ul className="space-y-2" data-testid="claude-sessions">
            {claude.sessions.map((s) => (
              <SessionRow key={s.pid} s={s} />
            ))}
          </ul>
        )}
        <p className="mt-3 flex items-center gap-1.5 text-[0.76em] text-faint">
          <Sparkles className="size-3" /> Found locally from Claude Code’s session registry, transcripts and
          running processes — nothing leaves your Mac. Background tasks are shell commands Claude started with
          “run in background” and subagents. Updates every 5 s.
        </p>
      </Card>
    </div>
  );
}

const TASK_STATUS: Record<ClaudeBackgroundTask['status'], { icon: typeof Bot; cls: string; label: string }> =
  {
    running: { icon: Activity, cls: 'text-accent', label: 'running' },
    completed: { icon: CircleCheck, cls: 'text-success', label: 'done' },
    failed: { icon: CircleX, cls: 'text-danger', label: 'failed' },
    killed: { icon: CircleSlash, cls: 'text-muted', label: 'stopped' },
    stopped: { icon: CircleSlash, cls: 'text-warning', label: 'interrupted' },
  };

function TaskRow({ t }: { t: ClaudeBackgroundTask }) {
  const st = TASK_STATUS[t.status];
  const Icon = t.kind === 'agent' ? Bot : Terminal;
  const running = t.status === 'running';
  const quiet = running && t.lastOutputAt ? (Date.now() - Date.parse(t.lastOutputAt)) / 1000 : null;
  return (
    <li
      className={cx(
        'flex items-start gap-2.5 rounded-md px-2 py-1.5 text-[0.82em]',
        running ? 'bg-accent/[0.05]' : 'opacity-75',
      )}
      data-testid="bg-task"
    >
      {running ? (
        <StatusDot tone="accent" pulse />
      ) : (
        <st.icon className={cx('mt-0.5 size-3.5 shrink-0', st.cls)} />
      )}
      <Icon className="mt-0.5 size-3.5 shrink-0 text-muted" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-fg" title={t.title}>
          {t.title}
          {t.kind === 'agent' && t.detail && <span className="text-faint"> · {t.detail} agent</span>}
        </div>
        {!running && t.summary && (
          <div className="truncate text-faint" title={t.summary}>
            {t.summary}
          </div>
        )}
        {running && quiet !== null && (
          <div className="text-faint">
            last output {since(quiet)} ago
            {t.outputBytes
              ? ` · ${t.outputBytes < 1024 ? `${t.outputBytes} B` : `${Math.round(t.outputBytes / 1024)} KB`}`
              : ''}
          </div>
        )}
      </div>
      <span className={cx('shrink-0', st.cls)}>{st.label}</span>
      <span className="w-14 shrink-0 text-right tabular-nums text-faint">
        {since(
          running ? t.startedAt : (Date.parse(t.endedAt ?? t.startedAt) - Date.parse(t.startedAt)) / 1000,
        )}
      </span>
    </li>
  );
}

function SessionRow({ s }: { s: ClaudeSession }) {
  const running = s.tasks.filter((t) => t.status === 'running').length;
  const [open, setOpen] = useState(running > 0);
  useEffect(() => {
    if (running > 0) setOpen(true);
  }, [running]);
  return (
    <li
      className="rounded-lg border border-line bg-surface-2/50 text-[0.86em]"
      data-testid={`session-${s.pid}`}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={!s.tasks.length}
        className="flex w-full items-center gap-3 px-3 py-2 text-left"
      >
        {s.tasks.length ? (
          open ? (
            <ChevronDown className="size-3.5 text-faint" />
          ) : (
            <ChevronRight className="size-3.5 text-faint" />
          )
        ) : (
          <span className="w-3.5" />
        )}
        <StatusDot tone={s.state === 'working' ? 'success' : 'neutral'} pulse={s.state === 'working'} />
        <span className="w-20 shrink-0 text-muted">{s.host}</span>
        <span className="min-w-0 flex-1 truncate text-fg" title={s.cwd ?? undefined}>
          {s.project ?? 'unknown folder'}
          {s.name && <span className="text-faint"> · {s.name}</span>}
        </span>
        {running > 0 && <Badge tone="info">{running} background</Badge>}
        {s.childProcesses > 0 && (
          <span
            className="shrink-0 text-[0.86em] text-faint"
            title="Processes this session has running (commands, MCP servers, …)"
          >
            {s.childProcesses} proc
          </span>
        )}
        <Badge tone={s.state === 'working' ? 'success' : 'neutral'}>{s.state}</Badge>
        <span className="w-14 shrink-0 text-right tabular-nums text-faint">{since(s.runningSeconds)}</span>
      </button>
      {open && s.tasks.length > 0 && (
        <ul className="space-y-0.5 border-t border-line px-2 py-1.5">
          {s.tasks.map((t) => (
            <TaskRow key={t.id} t={t} />
          ))}
        </ul>
      )}
    </li>
  );
}
