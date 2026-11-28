import { useCallback, useEffect, useState } from 'react';
import { ai } from '../lib/assistant';
import {
  ArrowRight,
  Boxes,
  Brain,
  CheckCircle2,
  Cpu,
  KeyRound,
  ListChecks,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  XCircle,
  Zap,
} from 'lucide-react';
import type { DashboardData, UsageSummary } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { bytes, taskTone, TASK_STATUS_LABEL, timeAgo } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  PageHeader,
  Segmented,
  Spinner,
  StatusDot,
  cx,
} from '../components/ui';
import type { FridayErrorInfo } from '@shared/types';
import { Hero } from '../components/hud/Hero';
import { CommandBottomBar, CommandGrid, CommandTopBar } from '../components/hud/CommandCenter';
import { AreaChart, compact, Delta, RingMeter } from '../components/charts';
import {
  leftPercent,
  resetLabel,
  runningTasks,
  useClaudeActivityPolling,
} from '../components/ClaudeActivity';
import { dayLabel, periodStats, totalOf } from './UsageScreen';
import { ShortcutTile, useShortcutRunner, useShortcuts } from './ShortcutsScreen';
import { TodayChallengesCard } from './ChallengesScreen';
import { DailyDashboardCard } from './DailyScreen';

function Stat({
  label,
  value,
  icon: Icon,
  tone,
}: {
  label: string;
  value: number | string;
  icon: typeof Brain;
  tone?: string;
}) {
  return (
    <div
      className="panel panel-hover rounded-2xl p-4"
      style={tone ? ({ '--tile': tone } as React.CSSProperties) : undefined}
    >
      <div className="flex items-center gap-2.5">
        <span className="icon-tile size-8">
          <Icon className="size-4" />
        </span>
        <span className="text-[0.8em] text-muted">{label}</span>
      </div>
      <div className="mt-3 text-[1.8em] font-semibold leading-none tracking-tight tabular-nums text-fg">
        {value}
      </div>
    </div>
  );
}

/** Token usage at a glance: today vs yesterday, 14-day trend, and period totals. */
function UsageWidget({ usage }: { usage: UsageSummary | null }) {
  const { navigate } = useApp();
  if (!usage)
    return (
      <div className="panel col-span-12 grid h-[300px] place-items-center rounded-2xl lg:col-span-8">
        <Spinner />
      </div>
    );
  const p = periodStats(usage.daily);
  return (
    <section className="panel col-span-12 rounded-2xl p-5 lg:col-span-8" data-testid="usage-widget">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-[0.82em] text-muted">
            <span className="icon-tile size-6">
              <Zap className="size-3.5" />
            </span>
            Token usage
          </div>
          <div className="mt-3 flex items-baseline gap-3">
            <span className="text-gradient text-[2.6em] font-semibold leading-none tracking-tight tabular-nums">
              {compact(p.today)}
            </span>
            <span className="text-[0.9em] text-muted">tokens today</span>
          </div>
          <div className="mt-2">
            <Delta now={p.today} before={p.yesterday} label="vs yesterday" />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 text-right">
          {[
            ['7 days', p.last7],
            ['30 days', totalOf(usage.last30Days)],
            ['All time', totalOf(usage.allTime)],
          ].map(([l, v]) => (
            <div key={l as string} className="rounded-xl border border-line bg-surface-3/40 px-3 py-2">
              <div className="text-[0.72em] text-faint">{l}</div>
              <div className="text-[1.05em] font-semibold tabular-nums text-fg">{compact(v as number)}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="mt-3">
        {usage.allTime.calls === 0 ? (
          <p className="py-10 text-center text-[0.88em] text-faint">
            Token counts appear here after {ai()} answers its first message.
          </p>
        ) : (
          <AreaChart
            height={190}
            ariaLabel="Tokens per day for the last 14 days"
            points={usage.daily.map((d) => ({
              key: d.date,
              label: dayLabel(d.date),
              value: totalOf(d),
              detail: (
                <div>
                  {d.calls} call{d.calls === 1 ? '' : 's'}
                </div>
              ),
            }))}
          />
        )}
      </div>
      <button
        type="button"
        onClick={() => navigate({ name: 'usage' })}
        className="mt-1 inline-flex items-center gap-1 text-[0.82em] text-muted hover:text-accent"
      >
        Open usage <ArrowRight className="size-3.5" />
      </button>
    </section>
  );
}

/** Pinned shortcuts as one-click buttons. */
function PinnedShortcuts() {
  const { navigate } = useApp();
  const runs = useApp((s) => s.shortcutRuns);
  const { list, reload } = useShortcuts();
  const { run, modals } = useShortcutRunner(() => void reload());
  const pinned = (list ?? []).filter((s) => s.pinned);
  if (!pinned.length) return null;
  return (
    <section data-testid="pinned-shortcuts">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[0.72em] font-semibold uppercase tracking-[0.14em] text-faint">Shortcuts</h2>
        <button
          type="button"
          onClick={() => navigate({ name: 'shortcuts' })}
          className="inline-flex items-center gap-1 text-[0.8em] text-muted hover:text-accent"
        >
          All shortcuts <ArrowRight className="size-3.5" />
        </button>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
        {pinned.map((s) => (
          <ShortcutTile
            key={s.id}
            s={s}
            run={runs[s.id]}
            compact
            onRun={() => run(s)}
            onOpen={() => navigate({ name: 'shortcuts', shortcutId: s.id })}
          />
        ))}
      </div>
      {modals}
    </section>
  );
}

/** Claude right now: plan headroom and what's running. */
function ClaudeWidget() {
  useClaudeActivityPolling();
  const { claude, navigate } = useApp();
  const working = claude.jobs.length + claude.sessions.filter((s) => s.state === 'working').length;
  const bg = runningTasks(claude.sessions);
  const l = claude.limits;
  return (
    <section
      className="panel col-span-12 flex flex-col rounded-2xl p-5 lg:col-span-4"
      data-testid="claude-widget"
    >
      <div className="flex items-center gap-2 text-[0.82em] text-muted">
        <span className="icon-tile size-6">
          <Cpu className="size-3.5" />
        </span>
        Claude live
        {working > 0 && (
          <span className="ml-auto flex items-center gap-1.5 text-[0.95em] text-accent">
            <StatusDot tone="accent" pulse />
            {working} working
          </span>
        )}
      </div>
      <div className="mt-4 flex flex-1 items-center justify-around">
        <RingMeter
          size={104}
          left={leftPercent(l?.session ?? null)}
          label="Session"
          sub={l?.session?.resetsAt ? resetLabel(l.session.resetsAt) : l ? '5-hour window' : 'no reading yet'}
        />
        <RingMeter
          size={104}
          left={leftPercent(l?.weekly ?? null)}
          label="This week"
          sub={l?.weekly?.resetsAt ? resetLabel(l.weekly.resetsAt) : l ? 'all models' : 'Check in Usage'}
        />
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        {[
          [`In ${ai()}`, claude.jobs.length],
          ['Sessions', claude.sessions.length],
          ['Background', bg],
        ].map(([lab, v]) => (
          <div key={lab as string} className="rounded-xl border border-line bg-surface-3/40 py-2">
            <div className="text-[1.15em] font-semibold tabular-nums text-fg">{v}</div>
            <div className="text-[0.7em] text-faint">{lab}</div>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={() => navigate({ name: 'usage' })}
        className="mt-3 inline-flex items-center gap-1 self-start text-[0.82em] text-muted hover:text-accent"
      >
        Details <ArrowRight className="size-3.5" />
      </button>
    </section>
  );
}

export function DashboardScreen() {
  const { navigate, loadMessages, live, approvals, setProvider, settings } = useApp();
  const command = settings?.appearance.style !== 'classic' && settings?.appearance.theme !== 'light';
  const [data, setData] = useState<DashboardData | null>(null);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [error, setError] = useState<FridayErrorInfo | null>(null);
  const [testing, setTesting] = useState(false);
  const [tab, setTab] = useState<DashboardTab>('overview');

  const load = useCallback(async () => {
    try {
      setData(await call('app:dashboard'));
      setError(null);
      setUsage(await call('usage:summary').catch(() => null));
    } catch (err) {
      setError(errorInfo(err));
    }
  }, []);

  const liveCount = Object.keys(live).length;
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load, approvals.length, liveCount]);

  if (error)
    return (
      <div className="p-8">
        <ErrorBanner error={error} onRetry={() => void load()} />
      </div>
    );
  if (!data)
    return (
      <div className="grid h-full place-items-center">
        <Spinner />
      </div>
    );
  const p = data.provider;

  return (
    <div className="flex h-full flex-col overflow-y-auto">
      {command ? (
        <CommandTopBar data={data} />
      ) : (
        <PageHeader
          title="Dashboard"
          subtitle="Live from FRIDAY’s database, data folder and Claude."
          actions={
            <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void load()}>
              Refresh
            </Button>
          }
        />
      )}
      <div
        className={cx(
          'stagger mx-auto w-full flex-1 space-y-4 pb-10',
          command ? 'max-w-[1600px] px-6' : 'max-w-[1400px] px-8',
        )}
      >
        <Segmented
          label="Dashboard view"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'overview', label: 'Overview' },
            {
              value: 'tasks',
              label: (
                <>
                  Tasks
                  {data.activeTasks.length > 0 && (
                    <span className="ml-1.5 tabular-nums text-faint">{data.activeTasks.length}</span>
                  )}
                </>
              ),
            },
            { value: 'conversations', label: 'Conversations' },
            { value: 'activity', label: 'Activity' },
          ]}
        />
        {tab === 'tasks' && <TasksTab data={data} />}
        {tab === 'conversations' && <ConversationsTab data={data} />}
        {tab === 'activity' && <ActivityTab data={data} />}
        {tab === 'overview' && (
          <>
            {command ? <CommandGrid data={data} usage={usage} /> : <Hero />}
            {!p.configured && (
              <div className="flex items-center gap-4 rounded-2xl border border-warning/25 bg-gradient-to-r from-warning/[0.09] to-transparent p-4">
                <span
                  className="icon-tile size-10"
                  style={{ '--tile': 'var(--warning)' } as React.CSSProperties}
                >
                  <KeyRound className="size-5" />
                </span>
                <div className="flex-1">
                  <p className="font-medium text-fg">Connect {ai()} to Claude</p>
                  <p className="text-[0.88em] text-muted">
                    {p.provider === 'claude-code'
                      ? `Using your Claude subscription through Claude Code: ${p.claudeCode?.message ?? 'checking…'}`
                      : 'Chat and agent tasks need an Anthropic API key — or use your Claude Pro/Max subscription through Claude Code.'}{' '}
                    Memory, projects, skills and backups work without it.
                  </p>
                </div>
                <Button variant="primary" onClick={() => navigate({ name: 'settings', section: 'ai' })}>
                  Set up
                </Button>
              </div>
            )}

            <DailyDashboardCard />

            <TodayChallengesCard />

            <PinnedShortcuts />

            <div className="grid grid-cols-12 gap-4">
              <UsageWidget usage={usage} />
              <ClaudeWidget />
            </div>

            <div className={cx('grid grid-cols-5 gap-4', command && 'hidden')}>
              <Stat label="Conversations" value={data.counts.conversations} icon={MessageSquare} />
              <Stat label="Memories" value={data.counts.memories} icon={Brain} tone="var(--accent-2)" />
              <Stat label="Projects" value={data.counts.projects} icon={Boxes} tone="var(--info)" />
              <Stat
                label="Tasks completed"
                value={data.counts.tasksCompleted}
                icon={CheckCircle2}
                tone="var(--success)"
              />
              <Stat
                label="Tasks failed"
                value={data.counts.tasksFailed}
                icon={XCircle}
                tone={data.counts.tasksFailed ? 'var(--danger)' : 'var(--text-faint)'}
              />
            </div>

            <div className="grid grid-cols-3 gap-4">
              <Card title="Provider" className="col-span-1">
                <div className="space-y-2 text-[0.9em]">
                  <div className="flex items-center gap-2">
                    <StatusDot
                      tone={
                        !p.configured
                          ? 'warning'
                          : p.lastCheck
                            ? p.lastCheck.ok
                              ? 'success'
                              : 'danger'
                            : 'neutral'
                      }
                    />
                    <span className="text-fg">
                      {!p.configured
                        ? p.provider === 'claude-code'
                          ? 'Claude Code not set up'
                          : 'No API key'
                        : p.lastCheck
                          ? p.lastCheck.ok
                            ? 'Connection verified'
                            : 'Last check failed'
                          : 'Configured · not tested'}
                    </span>
                  </div>
                  <p className="text-muted">
                    {p.provider === 'claude-code'
                      ? `Claude subscription via Claude Code${p.claudeCode?.version ? ` ${p.claudeCode.version}` : ''}`
                      : `API key: ${p.credentialSource === 'keychain' ? 'macOS Keychain (safeStorage)' : p.credentialSource === 'environment' ? 'ANTHROPIC_API_KEY environment variable' : 'none'}`}
                  </p>
                  {p.lastCheck && (
                    <p className="text-faint text-[0.92em]">
                      {p.lastCheck.message} · {timeAgo(p.lastCheck.at)}
                    </p>
                  )}
                  {p.configured && (
                    <Button
                      size="sm"
                      loading={testing}
                      onClick={async () => {
                        setTesting(true);
                        try {
                          setProvider(await call('provider:test'));
                          await load();
                        } finally {
                          setTesting(false);
                        }
                      }}
                    >
                      Test connection
                    </Button>
                  )}
                </div>
              </Card>

              <Card
                title="Pending approvals"
                className="col-span-1"
                actions={
                  data.pendingApprovals.length > 0 && (
                    <Badge tone="warning">{data.pendingApprovals.length}</Badge>
                  )
                }
              >
                {data.pendingApprovals.length === 0 ? (
                  <p className="text-[0.9em] text-faint">Nothing is waiting for you.</p>
                ) : (
                  <ul className="space-y-2">
                    {data.pendingApprovals.map((a) => (
                      <li key={a.id}>
                        <button
                          type="button"
                          className="flex w-full items-start gap-2 text-left"
                          onClick={() =>
                            a.conversationId &&
                            (navigate({ name: 'chat', conversationId: a.conversationId }),
                            void loadMessages(a.conversationId))
                          }
                        >
                          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                          <span className="min-w-0 flex-1 truncate font-mono text-[0.84em] text-fg">
                            {a.summary}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>

              <Card title="Storage" className="col-span-1">
                <dl className="space-y-1.5 text-[0.9em]">
                  <div className="flex justify-between">
                    <dt className="text-muted">Data directory</dt>
                    <dd className="tabular-nums text-fg">{bytes(data.storage.dataDirBytes)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-muted">Database</dt>
                    <dd className="tabular-nums text-fg">{bytes(data.storage.databaseBytes)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-muted">Workspace</dt>
                    <dd className="tabular-nums text-fg">{bytes(data.storage.workspaceBytes)}</dd>
                  </div>
                </dl>
                <p className="mt-2 text-[0.78em] text-faint">
                  Sizes are measured on disk (sampled for very large trees).
                </p>
              </Card>
            </div>

            <Card
              title="Recent projects"
              actions={
                <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'projects' })}>
                  All projects
                </Button>
              }
            >
              {data.recentProjects.length === 0 ? (
                <p className="text-[0.9em] text-faint">
                  No projects yet. Add an existing repository or ask {ai()} to create one.
                </p>
              ) : (
                <ul className="divide-y divide-line">
                  {data.recentProjects.map((p2) => (
                    <li key={p2.id}>
                      <button
                        type="button"
                        className="flex w-full items-center gap-3 py-2 text-left"
                        onClick={() => navigate({ name: 'projects', projectId: p2.id })}
                      >
                        <Boxes className="size-4 text-faint" />
                        <span className="flex-1 truncate text-[0.9em] text-fg">{p2.name}</span>
                        <span className="truncate text-[0.78em] text-faint">
                          {p2.technologies.slice(0, 3).join(' · ')}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </>
        )}
      </div>
      {command && <CommandBottomBar />}
    </div>
  );
}

function TaskList({ tasks }: { tasks: DashboardData['activeTasks'] }) {
  const { navigate } = useApp();
  return (
    <ul className="space-y-1.5">
      {tasks.map((t) => (
        <li key={t.id}>
          <button
            type="button"
            onClick={() => navigate({ name: 'tasks', taskId: t.id })}
            className="flex w-full items-center gap-2 text-left"
          >
            <ListChecks className="size-4 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate text-[0.9em] text-fg">{t.title}</span>
            <Badge tone={taskTone(t.status)}>{TASK_STATUS_LABEL[t.status]}</Badge>
          </button>
        </li>
      ))}
    </ul>
  );
}

type DashboardTab = 'overview' | 'tasks' | 'conversations' | 'activity';

function TasksTab({ data }: { data: DashboardData }) {
  const { navigate } = useApp();
  return (
    <div className="grid grid-cols-2 gap-4">
      <Card
        title="Active tasks"
        actions={
          <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'tasks' })}>
            All tasks
          </Button>
        }
      >
        {data.activeTasks.length === 0 ? (
          <p className="text-[0.9em] text-faint">No tasks running.</p>
        ) : (
          <TaskList tasks={data.activeTasks} />
        )}
      </Card>
      <Card title="Recently completed">
        {data.recentCompletedTasks.length === 0 ? (
          <p className="text-[0.9em] text-faint">Nothing completed yet.</p>
        ) : (
          <TaskList tasks={data.recentCompletedTasks} />
        )}
      </Card>
    </div>
  );
}

function ConversationsTab({ data }: { data: DashboardData }) {
  const { navigate, loadMessages } = useApp();
  return (
    <Card
      title="Recent conversations"
      actions={
        <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'chat', conversationId: null })}>
          New chat
        </Button>
      }
    >
      {data.recentConversations.length === 0 ? (
        <EmptyState title="No conversations yet" />
      ) : (
        <ul className="divide-y divide-line">
          {data.recentConversations.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => (navigate({ name: 'chat', conversationId: c.id }), void loadMessages(c.id))}
                className="flex w-full items-center gap-3 py-2 text-left hover:text-accent"
              >
                <MessageSquare className="size-4 shrink-0 text-faint" />
                <span className="min-w-0 flex-1 truncate text-[0.9em] text-fg">{c.title}</span>
                <span className="text-[0.78em] text-faint">
                  {c.messageCount ?? 0} msgs · {timeAgo(c.updatedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ActivityTab({ data }: { data: DashboardData }) {
  const { navigate } = useApp();
  return (
    <Card
      title="Recent activity"
      actions={
        <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'activity' })}>
          Activity log
        </Button>
      }
    >
      {data.recentActivity.length === 0 ? (
        <p className="text-[0.9em] text-faint">No activity yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {data.recentActivity.map((a) => (
            <li key={a.id} className="flex items-start gap-2 text-[0.84em]">
              <StatusDot tone={a.level === 'error' ? 'danger' : a.level === 'warn' ? 'warning' : 'neutral'} />
              <span className="min-w-0 flex-1 truncate text-muted">{a.summary}</span>
              <span className="shrink-0 text-faint">{timeAgo(a.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
