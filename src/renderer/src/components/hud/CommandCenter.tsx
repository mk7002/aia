import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  BatteryMedium,
  Bell,
  Bot,
  Brain,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Cpu,
  Info,
  LayoutGrid,
  MessageSquarePlus,
  Mic,
  Search,
  Server,
  Settings,
  ShieldAlert,
  Sparkles,
  SquareTerminal,
  Sunrise,
  Timer,
  User,
  Volume2,
  Wifi,
  WifiOff,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import type {
  Briefing,
  BriefingItem,
  DashboardData,
  Schedule,
  SystemVitals,
  UsageSummary,
} from '@shared/types';
import type { Shortcut } from '@shared/shortcuts';
import type { DailyReport, DailySettings } from '@shared/daily';
import { dateKey } from '@shared/challenges';
import { useApp, useOrbState, type Route } from '../../state/store';
import { call, errorInfo } from '../../lib/api';
import { ai } from '../../lib/assistant';
import { bytes } from '../../lib/format';
import { cx } from '../ui';
import { Orb } from './Orb';
import { Gauge } from './Gauge';
import { compact } from '../charts';
import { leftPercent, runningTasks, useClaudeActivityPolling } from '../ClaudeActivity';
import { totalOf } from '../../screens/UsageScreen';

// ---------------------------------------------------------------- shared bits

function Panel({
  title,
  right,
  className,
  children,
  testId,
}: {
  title: string;
  right?: ReactNode;
  className?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section
      className={cx('panel cc-frame flex min-w-0 flex-col rounded-xl p-4', className)}
      data-testid={testId}
      aria-label={title}
    >
      <header className="mb-3 flex items-center justify-between gap-2">
        <h2 className="cc-title">{title}</h2>
        {right}
      </header>
      {children}
    </section>
  );
}

function LinkButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mx-auto mt-auto flex items-center gap-1 pt-3 text-[0.82em] text-accent hover:underline"
    >
      {children} <ChevronRight className="size-3.5" />
    </button>
  );
}

/** A small animated "signal" next to active items (static when motion is reduced). */
function Bars({ n = 14, active = true }: { n?: number; active?: boolean }) {
  return (
    <span className={cx('cc-bars flex h-4 items-center gap-[2px]', !active && 'opacity-30')} aria-hidden>
      {Array.from({ length: n }, (_, i) => (
        <span
          key={i}
          style={{
            height: `${6 + ((i * 7) % 10)}px`,
            animationDelay: `${(i % 5) * 120}ms`,
            animationPlayState: active ? 'running' : 'paused',
          }}
        />
      ))}
    </span>
  );
}

const STATUS_TONE = {
  ok: 'text-success',
  warn: 'text-warning',
  bad: 'text-danger',
  idle: 'text-faint',
  info: 'text-accent',
} as const;
type Tone = keyof typeof STATUS_TONE;

const pad = (n: number) => String(n).padStart(2, '0');
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const isoDay = (d: Date) => ((d.getDay() + 6) % 7) + 1;
function inLabel(mins: number): string {
  if (mins <= 0) return 'now';
  const h = Math.floor(mins / 60);
  return h ? `in ${h}h ${mins % 60}m` : `in ${mins}m`;
}
const clock = (mins: number) => {
  const h = Math.floor(mins / 60);
  return { t: `${pad(((h + 11) % 12) + 1)}:${pad(mins % 60)}`, ap: h < 12 ? 'am' : 'pm' };
};

// ---------------------------------------------------------------- data

export interface CommandData {
  vitals: SystemVitals | null;
  briefing: Briefing | null;
  shortcuts: Shortcut[];
  automationsPaused: boolean;
  routines: Schedule[];
  daily: { settings: DailySettings; reports: DailyReport[] } | null;
}

function useCommandData(): CommandData & { reloadBriefing: () => void } {
  const live = useApp((s) => s.live);
  const approvals = useApp((s) => s.approvals);
  const dailyTick = useApp((s) => s.dailyTick);
  const [vitals, setVitals] = useState<SystemVitals | null>(null);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([]);
  const [automationsPaused, setPaused] = useState(false);
  const [routines, setRoutines] = useState<Schedule[]>([]);
  const [daily, setDaily] = useState<CommandData['daily']>(null);

  const reloadBriefing = useCallback(
    () =>
      void call('briefing:get')
        .then(setBriefing)
        .catch(() => undefined),
    [],
  );
  const liveCount = Object.keys(live).length;
  useEffect(() => {
    reloadBriefing();
    const t = setInterval(reloadBriefing, 60_000);
    return () => clearInterval(t);
  }, [reloadBriefing, liveCount, approvals.length]);
  useEffect(() => {
    const tick = () =>
      !document.hidden &&
      void call('system:vitals')
        .then(setVitals)
        .catch(() => undefined);
    tick();
    const t = setInterval(tick, 3000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const load = () => {
      void call('shortcuts:list')
        .then(setShortcuts)
        .catch(() => undefined);
      void call('shortcuts:automations')
        .then((r) => setPaused(r.paused))
        .catch(() => undefined);
      void call('routines:list')
        .then(setRoutines)
        .catch(() => undefined);
    };
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [liveCount]);
  useEffect(() => {
    void call('daily:get', { limit: 5 })
      .then((d) => setDaily(d))
      .catch(() => undefined);
  }, [dailyTick]);
  return { vitals, briefing, shortcuts, automationsPaused, routines, daily, reloadBriefing };
}

function useNow(ms = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

const armedShortcuts = (list: Shortcut[]) =>
  list.filter((s) => s.trusted && (s.triggers ?? []).some((t) => t.enabled));

// ---------------------------------------------------------------- top bar

function systemStatus(data: DashboardData, briefing: Briefing | null): { label: string; tone: Tone } {
  if (!data.provider.configured) return { label: 'Setup needed', tone: 'warn' };
  if (briefing?.items.some((i) => i.tone === 'alert')) return { label: 'Alert', tone: 'bad' };
  if (briefing?.items.some((i) => i.tone === 'attention')) return { label: 'Attention', tone: 'warn' };
  return { label: 'Optimal', tone: 'ok' };
}

export function CommandTopBar({ data }: { data: DashboardData }) {
  const { setPaletteOpen, navigate, approvals, settings, info } = useApp();
  const now = useNow();
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  useEffect(() => {
    void call('briefing:get')
      .then(setBriefing)
      .catch(() => undefined);
  }, [approvals.length]);
  const st = systemStatus(data, briefing);
  const operator = settings?.experience.addressAs?.trim() || 'Operator';
  return (
    <header
      className="drag grid grid-cols-[1fr_auto_1fr] items-center gap-4 px-6 pb-4 pt-5"
      data-testid="command-topbar"
    >
      <div className="no-drag flex items-center">
        <span
          className="panel inline-flex items-center gap-2.5 rounded-lg px-3 py-1.5"
          data-testid="system-status"
        >
          <span className="cc-title !text-fg">System status</span>
          <span
            className={cx(
              'flex items-center gap-1.5 text-[0.74em] font-semibold uppercase tracking-[0.14em]',
              STATUS_TONE[st.tone],
            )}
          >
            <span className="size-1.5 rounded-full bg-current shadow-[0_0_8px_currentColor]" />
            {st.label}
          </span>
        </span>
      </div>
      <div className="text-center" aria-live="off">
        <div className="text-[0.8em] text-muted">
          {now.toLocaleDateString(undefined, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          })}
        </div>
        <div
          className="cc-glow-text font-mono text-[1.9em] font-semibold leading-none tracking-[0.06em] text-accent tabular-nums"
          data-testid="cc-clock"
        >
          {now.toLocaleTimeString(undefined, {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          })}
        </div>
      </div>
      <div className="no-drag flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="panel flex h-9 w-56 items-center gap-2 rounded-lg px-3 text-[0.84em] text-faint hover:text-muted"
          aria-label="Search or run a command"
        >
          <Search className="size-3.5" />
          <span className="flex-1 text-left">Search…</span>
          <kbd className="font-mono text-[0.85em]">⌘K</kbd>
        </button>
        <button
          type="button"
          className="panel relative grid size-9 place-items-center rounded-lg text-muted hover:text-fg"
          aria-label="Dashboard views"
          onClick={() => navigate({ name: 'usage' })}
          title="Usage"
        >
          <LayoutGrid className="size-4" />
        </button>
        <button
          type="button"
          className="panel relative grid size-9 place-items-center rounded-lg text-muted hover:text-fg"
          aria-label={
            approvals.length ? `${approvals.length} waiting for approval` : 'Nothing waiting for approval'
          }
          title="Approvals"
          onClick={() => navigate({ name: 'tasks' })}
        >
          <Bell className="size-4" />
          {approvals.length > 0 && (
            <span className="absolute -right-1 -top-1 grid min-w-4 place-items-center rounded-full bg-warning px-1 text-[0.62em] font-bold text-black">
              {approvals.length}
            </span>
          )}
        </button>
        <button
          type="button"
          className="panel grid size-9 place-items-center rounded-lg text-muted hover:text-fg"
          aria-label="Settings"
          onClick={() => navigate({ name: 'settings' })}
        >
          <Settings className="size-4" />
        </button>
        <span className="panel flex h-9 items-center gap-2 rounded-lg pl-3 pr-1.5">
          <span className="text-right leading-tight">
            <span className="block text-[0.8em] font-semibold text-fg">{operator}</span>
            <span className="block text-[0.66em] text-faint">
              {(info?.chip.name ?? 'FRIDAY').toUpperCase()} operator
            </span>
          </span>
          <span className="grid size-7 place-items-center rounded-full border border-line-strong text-accent">
            <User className="size-3.5" />
          </span>
        </span>
      </div>
    </header>
  );
}

// ---------------------------------------------------------------- grid

function OverviewRow({
  icon: Icon,
  name,
  status,
  tone,
  onClick,
}: {
  icon: LucideIcon;
  name: string;
  status: string;
  tone: Tone;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="cc-row flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left"
      data-testid={`core-${name}`}
    >
      <span className="icon-tile size-7 shrink-0">
        <Icon className="size-3.5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[0.84em] font-medium text-fg">{name}</span>
        <span className={cx('block truncate text-[0.72em]', STATUS_TONE[tone])}>{status}</span>
      </span>
    </button>
  );
}

const FEED_TAG: Record<BriefingItem['tone'], { tag: string; icon: LucideIcon; cls: string }> = {
  alert: { tag: 'ALERT', icon: ShieldAlert, cls: 'text-danger' },
  attention: { tag: 'WARN', icon: AlertTriangle, cls: 'text-warning' },
  info: { tag: 'INFO', icon: Info, cls: 'text-accent' },
  ok: { tag: 'OK', icon: CheckCircle2, cls: 'text-success' },
};

function linkRoute(item: BriefingItem): Route | null {
  if (!item.link) return null;
  const r = item.link.route;
  return r === 'tasks'
    ? { name: 'tasks', taskId: item.link.id }
    : r === 'projects'
      ? { name: 'projects', projectId: item.link.id }
      : r === 'settings'
        ? { name: 'settings', section: 'ai' }
        : r === 'chat'
          ? { name: 'chat', conversationId: item.link.id ?? null }
          : r === 'challenges'
            ? { name: 'challenges' }
            : r === 'knowledge'
              ? { name: 'knowledge', entityId: item.link.id }
              : { name: r };
}

function AgentCard({
  icon: Icon,
  name,
  status,
  active,
  tone,
  color,
  onClick,
}: {
  icon: LucideIcon;
  name: string;
  status: string;
  active: boolean;
  tone: Tone;
  color: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="cc-row flex items-center gap-3 rounded-lg px-3 py-2.5 text-left"
      style={{ '--tile': color } as CSSProperties}
      data-testid="agent-card"
      aria-label={`${name}: ${status}`}
    >
      <span className="icon-tile size-9 shrink-0">
        <Icon className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.86em] font-medium text-fg">{name}</span>
        <span className={cx('flex items-center gap-1.5 truncate text-[0.72em]', STATUS_TONE[tone])}>
          <span className="size-1.5 shrink-0 rounded-full bg-current" />
          {status}
        </span>
      </span>
      <span style={{ color }}>
        <Bars n={6} active={active} />
      </span>
    </button>
  );
}

interface TimelineItem {
  key: string;
  minutes: number;
  title: string;
  done: boolean;
  route: Route;
}

function timeline(now: Date, d: CommandData): TimelineItem[] {
  const today = dateKey(now);
  const wd = isoDay(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const items: TimelineItem[] = [];
  if (d.daily?.settings) {
    for (const kind of ['standup', 'wrapup'] as const) {
      const sch = d.daily.settings[kind];
      if (!sch.enabled || !sch.days.includes(wd)) continue;
      const done = d.daily.reports.some((r) => r.kind === kind && r.day === today);
      items.push({
        key: kind,
        minutes: toMin(sch.time),
        title: kind === 'standup' ? 'Daily standup' : 'End-of-day wrap-up',
        done,
        route: { name: 'daily' },
      });
    }
  }
  for (const r of d.routines) {
    if (!r.enabled) continue;
    const next = new Date(r.nextRunAt);
    if (dateKey(next) === today)
      items.push({
        key: `r${r.id}`,
        minutes: next.getHours() * 60 + next.getMinutes(),
        title: r.title,
        done: false,
        route: { name: 'routines' },
      });
    else if (r.lastRunAt && dateKey(new Date(r.lastRunAt)) === today) {
      const last = new Date(r.lastRunAt);
      items.push({
        key: `rl${r.id}`,
        minutes: last.getHours() * 60 + last.getMinutes(),
        title: r.title,
        done: true,
        route: { name: 'routines' },
      });
    }
  }
  for (const s of d.shortcuts) {
    for (const t of s.triggers ?? []) {
      if (t.type !== 'schedule' || !t.enabled || !t.days.includes(wd)) continue;
      const m = toMin(t.time);
      items.push({
        key: `s${s.id}${t.id}`,
        minutes: m,
        title: s.name,
        done: m <= nowMin,
        route: { name: 'shortcuts', shortcutId: s.id },
      });
    }
  }
  return items.sort((a, b) => a.minutes - b.minutes);
}

/** A small constellation drawn from the counts (decoration; the numbers beside it are the data). */
function Constellation({ seed }: { seed: number }) {
  const pts = useMemo(() => {
    let x = seed * 9301 + 49297;
    const rnd = () => (x = (x * 9301 + 49297) % 233280) / 233280;
    return Array.from({ length: 11 }, (_, i) => ({
      x: 8 + (i / 10) * 184 + (rnd() - 0.5) * 14,
      y: 18 + rnd() * 64,
    }));
  }, [seed]);
  return (
    <svg viewBox="0 0 200 100" className="h-24 w-full" aria-hidden>
      <polyline
        points={pts.map((p) => `${p.x},${p.y}`).join(' ')}
        fill="none"
        stroke="var(--accent)"
        strokeOpacity="0.45"
        strokeWidth="0.8"
      />
      {pts.map((p, i) => (
        <circle
          key={i}
          cx={p.x}
          cy={p.y}
          r={i % 3 === 0 ? 2.4 : 1.6}
          fill="var(--accent)"
          style={{ filter: 'drop-shadow(0 0 3px var(--accent))' }}
        />
      ))}
    </svg>
  );
}

export function CommandGrid({ data, usage }: { data: DashboardData; usage: UsageSummary | null }) {
  const { navigate, newConversation, live, settings, info, claude, setPaletteOpen, toast } = useApp();
  useClaudeActivityPolling();
  const d = useCommandData();
  const orb = useOrbState();
  const now = useNow(30_000);
  const name = ai();
  const p = data.provider;
  const runs = Object.values(live);
  const ccRunning = runningTasks(claude.sessions);
  const armed = armedShortcuts(d.shortcuts);
  const voiceOn = !!settings?.experience.voice.enabled;
  const mem = d.vitals ? (d.vitals.memory.usedBytes / d.vitals.memory.totalBytes) * 100 : null;
  const disk = d.vitals?.disk ? (1 - d.vitals.disk.freeBytes / d.vitals.disk.totalBytes) * 100 : null;
  const busy = (d.vitals?.cpuPercent ?? 0) > 85 || (mem ?? 0) > 92;
  const providerName = p.provider === 'claude-code' ? 'Claude Code' : 'Claude API';
  const model =
    p.provider === 'claude-code' ? settings?.ai.claudeCodeModel || 'account default' : settings?.ai.model;
  const tl = timeline(now, d);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const enabledRoutines = d.routines.filter((r) => r.enabled).length;
  const standup = d.daily?.settings?.standup;
  const tokensToday = usage?.daily.length ? totalOf(usage.daily[usage.daily.length - 1]!) : null;
  const sessionLeft = leftPercent(claude.limits?.session ?? null);
  const weeklyLeft = leftPercent(claude.limits?.weekly ?? null);

  return (
    <div className="space-y-4" data-testid="command-center">
      {/* Row 1: core overview · AI core · live feed */}
      <div className="grid grid-cols-12 gap-4">
        <Panel title="AI core overview" className="col-span-12 lg:col-span-3" testId="core-overview">
          <div className="space-y-1.5">
            <OverviewRow
              icon={Sparkles}
              name="AI Core"
              status={p.configured ? `Active · ${providerName}` : 'Not connected'}
              tone={p.configured ? 'ok' : 'warn'}
              onClick={() => navigate({ name: 'settings', section: 'ai' })}
            />
            <OverviewRow
              icon={Brain}
              name="Memory"
              status={`${data.counts.memories.toLocaleString()} stored`}
              tone="info"
              onClick={() => navigate({ name: 'memory' })}
            />
            <OverviewRow
              icon={Volume2}
              name="Voice"
              status={voiceOn ? 'Online' : 'Off'}
              tone={voiceOn ? 'ok' : 'idle'}
              onClick={() => navigate({ name: 'settings', section: 'experience' })}
            />
            <OverviewRow
              icon={Bot}
              name="Agents"
              status={runs.length + ccRunning ? `${runs.length + ccRunning} running` : 'Idle'}
              tone={runs.length + ccRunning ? 'ok' : 'idle'}
              onClick={() => navigate({ name: 'tasks' })}
            />
            <OverviewRow
              icon={Zap}
              name="Automations"
              status={d.automationsPaused ? 'Paused' : armed.length ? `${armed.length} armed` : 'None set up'}
              tone={d.automationsPaused ? 'warn' : armed.length ? 'ok' : 'idle'}
              onClick={() => navigate({ name: 'shortcuts' })}
            />
            <OverviewRow
              icon={Server}
              name="System"
              status={!d.vitals ? 'Checking…' : busy ? 'High load' : 'Optimal'}
              tone={!d.vitals ? 'idle' : busy ? 'warn' : 'ok'}
              onClick={() => navigate({ name: 'activity' })}
            />
          </div>
        </Panel>

        <section
          className="panel cc-frame relative col-span-12 flex min-h-[300px] flex-col items-center justify-center overflow-hidden rounded-xl lg:col-span-6"
          aria-label="AI core"
          data-testid="ai-core"
        >
          <svg
            viewBox="0 0 600 300"
            className="pointer-events-none absolute inset-0 h-full w-full"
            preserveAspectRatio="xMidYMid slice"
            aria-hidden
          >
            <ellipse
              cx="300"
              cy="150"
              rx="260"
              ry="70"
              fill="none"
              stroke="var(--accent)"
              strokeOpacity="0.18"
            />
            <ellipse
              cx="300"
              cy="150"
              rx="210"
              ry="110"
              fill="none"
              stroke="var(--accent)"
              strokeOpacity="0.1"
              transform="rotate(-14 300 150)"
            />
            <ellipse
              cx="300"
              cy="284"
              rx="120"
              ry="12"
              fill="none"
              stroke="var(--accent)"
              strokeOpacity="0.35"
            />
            <ellipse
              cx="300"
              cy="284"
              rx="80"
              ry="7"
              fill="none"
              stroke="var(--accent)"
              strokeOpacity="0.5"
            />
          </svg>
          <button
            type="button"
            onClick={() => void newConversation()}
            className="relative flex flex-col items-center"
            title={`Start a conversation with ${name}`}
          >
            <Orb state={orb} size={236} />
            <span
              className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center rounded-full"
              style={{
                background:
                  'radial-gradient(closest-side, rgb(3 9 21 / 0.82), rgb(3 9 21 / 0.5) 60%, transparent 85%)',
              }}
            >
              <span
                className="cc-glow-text text-[2.1em] font-semibold tracking-[0.32em] text-fg"
                data-testid="core-name"
              >
                {name}
              </span>
              <span className="mt-1 text-[0.72em] font-semibold tracking-[0.4em] text-accent">AI CORE</span>
              {info?.version && <span className="mt-0.5 text-[0.66em] text-muted">v{info.version}</span>}
            </span>
          </button>
          <p className="relative mt-3 max-w-[80%] truncate text-center text-[0.84em] text-muted">
            {d.briefing?.greeting ?? ' '}
          </p>
        </section>

        <Panel
          title="Live intelligence feed"
          className="col-span-12 lg:col-span-3"
          testId="intel-feed"
          right={
            <span className="flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[0.62em] font-bold tracking-wider text-success">
              <span className="size-1.5 rounded-full bg-current pulse-dot" /> LIVE
            </span>
          }
        >
          <ul className="space-y-1.5">
            {(d.briefing?.items ?? []).slice(0, 6).map((i) => {
              const T = FEED_TAG[i.tone];
              const route = linkRoute(i);
              return (
                <li key={i.id}>
                  <button
                    type="button"
                    disabled={!route}
                    onClick={() => route && navigate(route)}
                    className="cc-row flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left disabled:cursor-default"
                  >
                    <T.icon className={cx('mt-0.5 size-4 shrink-0', T.cls)} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[0.8em] font-medium text-fg">{i.title}</span>
                      {i.detail && <span className="block truncate text-[0.7em] text-faint">{i.detail}</span>}
                    </span>
                    <span className={cx('text-[0.6em] font-bold tracking-wider', T.cls)}>{T.tag}</span>
                  </button>
                </li>
              );
            })}
            {d.briefing && d.briefing.items.length === 0 && (
              <li className="py-6 text-center text-[0.84em] text-faint">All quiet. Nothing needs you.</li>
            )}
          </ul>
          <LinkButton onClick={() => navigate({ name: 'activity' })}>View all activity</LinkButton>
        </Panel>
      </div>

      {/* Row 2: agents · timeline · quick commands */}
      <div className="grid grid-cols-12 gap-4">
        <Panel title="Active agents" className="col-span-12 xl:col-span-5" testId="agents">
          <div className="grid grid-cols-2 gap-2 2xl:grid-cols-3">
            <AgentCard
              icon={Sparkles}
              name={`${name.charAt(0)}${name.slice(1).toLowerCase()} agent`}
              status={runs.length ? `Active · ${runs.length} task${runs.length === 1 ? '' : 's'}` : 'Standby'}
              active={runs.length > 0}
              tone={runs.length ? 'ok' : 'idle'}
              color="var(--accent)"
              onClick={() => navigate({ name: 'tasks' })}
            />
            <AgentCard
              icon={SquareTerminal}
              name="Claude Code"
              status={
                ccRunning
                  ? `Active · ${ccRunning} running`
                  : claude.sessions.length
                    ? `Standby · ${claude.sessions.length} session${claude.sessions.length === 1 ? '' : 's'}`
                    : 'Standby'
              }
              active={ccRunning > 0}
              tone={ccRunning ? 'ok' : 'idle'}
              color="#a78bfa"
              onClick={() => navigate({ name: 'usage' })}
            />
            <AgentCard
              icon={Workflow}
              name="Automations"
              status={d.automationsPaused ? 'Paused' : armed.length ? `Armed · ${armed.length}` : 'Standby'}
              active={!d.automationsPaused && armed.length > 0}
              tone={d.automationsPaused ? 'warn' : armed.length ? 'ok' : 'idle'}
              color="#34d399"
              onClick={() => navigate({ name: 'shortcuts' })}
            />
            <AgentCard
              icon={Sunrise}
              name="Daily reports"
              status={standup?.enabled ? `Standup ${standup.time}` : 'Off'}
              active={false}
              tone={standup?.enabled ? 'info' : 'idle'}
              color="#fbbf24"
              onClick={() => navigate({ name: 'daily' })}
            />
            <AgentCard
              icon={CalendarClock}
              name="Routines"
              status={enabledRoutines ? `${enabledRoutines} scheduled` : 'Standby'}
              active={false}
              tone={enabledRoutines ? 'info' : 'idle'}
              color="#60a5fa"
              onClick={() => navigate({ name: 'routines' })}
            />
            <AgentCard
              icon={Brain}
              name="Memory"
              status={`${data.counts.memories.toLocaleString()} memories`}
              active={false}
              tone="info"
              color="#f472b6"
              onClick={() => navigate({ name: 'memory' })}
            />
          </div>
        </Panel>

        <Panel
          title="Mission timeline"
          className="col-span-12 md:col-span-7 xl:col-span-4"
          testId="timeline"
          right={<span className="text-[0.72em] text-faint">Today</span>}
        >
          {tl.length === 0 ? (
            <p className="py-6 text-center text-[0.84em] text-faint">
              Nothing scheduled today. Daily reports, routines and timed shortcuts show up here.
            </p>
          ) : (
            <ol className="space-y-2.5">
              {tl.slice(0, 6).map((it) => {
                const c = clock(it.minutes);
                const past = it.minutes <= nowMin;
                const status = it.done ? 'Done' : past ? 'Due' : inLabel(it.minutes - nowMin);
                return (
                  <li key={it.key}>
                    <button
                      type="button"
                      onClick={() => navigate(it.route)}
                      className="grid w-full grid-cols-[46px_12px_1fr_auto] items-center gap-2 text-left"
                    >
                      <span className="text-right text-[0.72em] leading-tight tabular-nums text-muted">
                        {c.t}
                        <br />
                        {c.ap}
                      </span>
                      <span
                        className={cx(
                          'size-2 justify-self-center rounded-full',
                          it.done
                            ? 'bg-success'
                            : past
                              ? 'bg-warning'
                              : 'bg-accent shadow-[0_0_8px_var(--accent)]',
                        )}
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-[0.84em] text-fg">{it.title}</span>
                        <span
                          className="mt-1 block h-[2px] rounded-full bg-gradient-to-r from-accent/80 to-transparent"
                          style={{ width: it.done ? '100%' : past ? '70%' : '40%' }}
                        />
                      </span>
                      <span
                        className={cx(
                          'text-[0.72em] tabular-nums',
                          it.done ? 'text-success' : past ? 'text-warning' : 'text-muted',
                        )}
                      >
                        {status}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          <LinkButton onClick={() => navigate({ name: 'routines' })}>View full schedule</LinkButton>
        </Panel>

        <Panel
          title="Quick commands"
          className="col-span-12 md:col-span-5 xl:col-span-3"
          testId="quick-commands"
        >
          <div className="space-y-1.5">
            {(
              [
                [MessageSquarePlus, 'Start new chat', () => void newConversation()],
                [Sunrise, 'Open daily standup', () => navigate({ name: 'daily' })],
                [Workflow, 'Run a shortcut', () => navigate({ name: 'shortcuts' })],
                [
                  Mic,
                  `Quick Ask ${name}`,
                  () =>
                    void call('window:quickAsk', { show: true }).catch((e) =>
                      toast(errorInfo(e).message, 'error'),
                    ),
                ],
                [Search, 'Command palette', () => setPaletteOpen(true)],
              ] as Array<[LucideIcon, string, () => void]>
            ).map(([Icon, label, go]) => (
              <button
                key={label}
                type="button"
                onClick={go}
                className="cc-row flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[0.84em] text-fg"
              >
                <Icon className="size-4 text-accent" />
                {label}
              </button>
            ))}
          </div>
        </Panel>
      </div>

      {/* Row 3: system · memory · LLM */}
      <div className="grid grid-cols-12 gap-4">
        <Panel
          title="System monitor"
          className="col-span-12 md:col-span-6 xl:col-span-4"
          testId="system-monitor"
        >
          <div className="flex flex-1 items-center justify-around">
            <Gauge label="CPU" value={d.vitals?.cpuPercent ?? null} size={84} />
            <Gauge
              label="RAM"
              value={mem}
              size={84}
              detail={d.vitals ? bytes(d.vitals.memory.usedBytes) : undefined}
            />
            <Gauge
              label="Disk"
              value={disk}
              size={84}
              warnAt={90}
              detail={d.vitals?.disk ? `${bytes(d.vitals.disk.freeBytes)} free` : undefined}
            />
          </div>
        </Panel>

        <Panel
          title="Memory insights"
          className="col-span-12 md:col-span-6 xl:col-span-4"
          testId="memory-insights"
        >
          <div className="grid flex-1 grid-cols-[1fr_auto] items-center gap-4">
            <Constellation seed={data.counts.memories + data.counts.conversations} />
            <dl className="space-y-2 text-right">
              {(
                [
                  ['Memories', data.counts.memories],
                  ['Conversations', data.counts.conversations],
                  ['Tasks done', data.counts.tasksCompleted],
                ] as const
              ).map(([l, v]) => (
                <div key={l}>
                  <dt className="text-[0.7em] text-faint">{l}</dt>
                  <dd className="text-[1.25em] font-semibold leading-tight tabular-nums text-fg">
                    {v.toLocaleString()}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
          <LinkButton onClick={() => navigate({ name: 'memory' })}>View memory</LinkButton>
        </Panel>

        <Panel
          title="LLM status"
          className="col-span-12 xl:col-span-4"
          testId="llm-status"
          right={
            <span className={cx('text-[0.72em]', p.configured ? 'text-success' : 'text-warning')}>
              {p.configured ? 'Connected' : 'Not connected'}
            </span>
          }
        >
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                [Cpu, providerName, p.configured ? 'Connected' : 'Not set up', p.configured ? 'ok' : 'warn'],
                [Sparkles, 'Model', model || '—', 'info'],
                [Zap, 'Tokens today', tokensToday === null ? '—' : compact(tokensToday), 'info'],
                [
                  Timer,
                  'Plan limit left',
                  sessionLeft === null
                    ? p.provider === 'claude-code'
                      ? 'Not checked yet'
                      : 'API billing'
                    : `${sessionLeft}% session${weeklyLeft === null ? '' : ` · ${weeklyLeft}% week`}`,
                  sessionLeft !== null && sessionLeft <= 15 ? 'warn' : 'info',
                ],
              ] as Array<[LucideIcon, string, string, Tone]>
            ).map(([Icon, label, value, tone]) => (
              <button
                key={label}
                type="button"
                onClick={() =>
                  navigate(
                    label === 'Tokens today' || label === 'Plan limit left'
                      ? { name: 'usage' }
                      : { name: 'settings', section: 'ai' },
                  )
                }
                className="cc-row flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left"
              >
                <span className="icon-tile size-7 shrink-0">
                  <Icon className="size-3.5" />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[0.8em] font-medium text-fg">{label}</span>
                  <span className={cx('block truncate text-[0.7em]', STATUS_TONE[tone])}>{value}</span>
                </span>
              </button>
            ))}
          </div>
          <LinkButton onClick={() => navigate({ name: 'settings', section: 'ai' })}>
            Manage provider
          </LinkButton>
        </Panel>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- bottom bar

function Chip({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return (
    <span className="panel flex items-center gap-2 rounded-lg px-3 py-1.5">
      <Icon className="size-3.5 text-accent" />
      <span className="leading-tight">
        <span className="block text-[0.64em] text-faint">{label}</span>
        <span className="block text-[0.78em] font-medium text-fg">{value}</span>
      </span>
    </span>
  );
}

function uptime(s: number): string {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d ? `${d}d ${h}h` : `${h}h ${Math.floor((s % 3600) / 60)}m`;
}

export function CommandBottomBar() {
  const { toast, settings } = useApp();
  const orb = useOrbState();
  const [vitals, setVitals] = useState<SystemVitals | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => {
    const tick = () =>
      !document.hidden &&
      void call('system:vitals')
        .then(setVitals)
        .catch(() => undefined);
    tick();
    const t = setInterval(tick, 30_000);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      clearInterval(t);
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  const name = ai();
  const stateLabel: Record<string, string> = {
    idle: 'Ready when you are',
    thinking: 'Thinking…',
    working: 'Working…',
    waiting: 'Waiting for your approval',
    speaking: 'Speaking…',
    error: 'Something went wrong',
    offline: 'Not connected',
  };

  const briefing = async () => {
    if (speaking) {
      await call('voice:stop').catch(() => undefined);
      setSpeaking(false);
      return;
    }
    try {
      const b = await call('briefing:get');
      const text = [b.greeting, b.summary, ...b.items.slice(0, 5).map((i) => i.title)]
        .filter(Boolean)
        .join('. ');
      const r = await call('voice:speak', { text });
      if (!r.spoken)
        toast(
          settings?.experience.voice.enabled
            ? 'Couldn’t speak the briefing.'
            : 'Turn on voice in Settings → Experience to hear the briefing.',
          'info',
        );
      else {
        setSpeaking(true);
        setTimeout(() => setSpeaking(false), Math.min(60_000, text.length * 70));
      }
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };

  return (
    <footer
      className="sticky bottom-0 z-20 mt-6 bg-gradient-to-t from-bg via-bg to-bg/0 px-6 pb-4 pt-6"
      data-testid="command-bottombar"
    >
      <div
        className="panel grid grid-cols-[1fr_auto_1fr] items-center gap-4 rounded-xl px-4 py-2.5"
        style={{ background: 'linear-gradient(180deg, #0a1b36, #050f22)' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Chip icon={Server} label="Host" value={vitals?.host ?? '…'} />
          <Chip icon={Activity} label="Uptime" value={vitals ? uptime(vitals.uptimeSeconds) : '…'} />
          <Chip icon={online ? Wifi : WifiOff} label="Network" value={online ? 'Online' : 'Offline'} />
          {vitals?.battery && (
            <Chip
              icon={BatteryMedium}
              label="Battery"
              value={`${vitals.battery.percent}%${vitals.battery.charging ? ' ⚡' : ''}`}
            />
          )}
        </div>
        <button
          type="button"
          onClick={() =>
            void call('window:quickAsk', { show: true }).catch((e) => toast(errorInfo(e).message, 'error'))
          }
          className="cc-talk flex items-center gap-4 rounded-full px-6 py-2"
          data-testid="talk-button"
        >
          <span className="text-accent">
            <Bars n={8} active={orb !== 'offline'} />
          </span>
          <span className="text-center leading-tight">
            <span className="cc-glow-text block text-[0.92em] font-semibold tracking-[0.2em] text-accent">
              TALK TO {name}
            </span>
            <span className="block text-[0.7em] text-muted">{stateLabel[orb] ?? ''}</span>
          </span>
          <span className="text-accent">
            <Bars n={8} active={orb !== 'offline'} />
          </span>
        </button>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => void briefing()}
            className="panel flex items-center gap-2 rounded-lg px-3.5 py-2 text-[0.84em] text-fg hover:border-line-strong"
            data-testid="exec-briefing"
          >
            <Volume2 className="size-4 text-accent" />
            {speaking ? 'Stop briefing' : 'Executive briefing'}
          </button>
        </div>
      </div>
    </footer>
  );
}
