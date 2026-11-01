import { useCallback, useEffect, useState } from 'react';
import { Boxes, Brain, CheckCircle2, KeyRound, ListChecks, MessageSquare, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import type { DashboardData } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { bytes, taskTone, TASK_STATUS_LABEL, timeAgo } from '../lib/format';
import { Badge, Button, Card, EmptyState, ErrorBanner, PageHeader, Spinner, StatusDot } from '../components/ui';
import type { FridayErrorInfo } from '@shared/types';

function Stat({ label, value, icon: Icon }: { label: string; value: number | string; icon: typeof Brain }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="flex items-center justify-between text-[0.8em] text-muted">
        {label}
        <Icon className="size-4 text-faint" />
      </div>
      <div className="mt-2 text-[1.6em] font-semibold tabular-nums text-fg">{value}</div>
    </div>
  );
}

export function DashboardScreen() {
  const { navigate, loadMessages, live, approvals, setProvider } = useApp();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<FridayErrorInfo | null>(null);
  const [testing, setTesting] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await call('app:dashboard'));
      setError(null);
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

  if (error) return <div className="p-8"><ErrorBanner error={error} onRetry={() => void load()} /></div>;
  if (!data) return <div className="grid h-full place-items-center"><Spinner /></div>;
  const p = data.provider;

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader title="Dashboard" subtitle="Everything below is read from FRIDAY’s database and data directory." actions={<Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void load()}>Refresh</Button>} />
      <div className="space-y-6 p-8">
        {!p.configured && (
          <div className="flex items-center gap-4 rounded-xl border border-warning/30 bg-warning/[0.06] p-4">
            <KeyRound className="size-5 text-warning" />
            <div className="flex-1">
              <p className="font-medium text-fg">Connect FRIDAY to Claude</p>
              <p className="text-[0.88em] text-muted">
                {p.provider === 'claude-code'
                  ? `Using your Claude subscription through Claude Code: ${p.claudeCode?.message ?? 'checking…'}`
                  : 'Chat and agent tasks need an Anthropic API key — or use your Claude Pro/Max subscription through Claude Code.'}{' '}
                Memory, projects, skills, backups and the SDK parity analyzer work without it.
              </p>
            </div>
            <Button variant="primary" onClick={() => navigate({ name: 'settings', section: 'ai' })}>Set up</Button>
          </div>
        )}

        <div className="grid grid-cols-5 gap-3">
          <Stat label="Conversations" value={data.counts.conversations} icon={MessageSquare} />
          <Stat label="Memories" value={data.counts.memories} icon={Brain} />
          <Stat label="Projects" value={data.counts.projects} icon={Boxes} />
          <Stat label="Tasks completed" value={data.counts.tasksCompleted} icon={CheckCircle2} />
          <Stat label="Tasks failed" value={data.counts.tasksFailed} icon={XCircle} />
        </div>

        <div className="grid grid-cols-3 gap-6">
          <Card title="Provider" className="col-span-1">
            <div className="space-y-2 text-[0.9em]">
              <div className="flex items-center gap-2">
                <StatusDot tone={!p.configured ? 'warning' : p.lastCheck ? (p.lastCheck.ok ? 'success' : 'danger') : 'neutral'} />
                <span className="text-fg">{!p.configured ? (p.provider === 'claude-code' ? 'Claude Code not set up' : 'No API key') : p.lastCheck ? (p.lastCheck.ok ? 'Connection verified' : 'Last check failed') : 'Configured · not tested'}</span>
              </div>
              <p className="text-muted">{p.provider === 'claude-code' ? `Claude subscription via Claude Code${p.claudeCode?.version ? ` ${p.claudeCode.version}` : ''}` : `API key: ${p.credentialSource === 'keychain' ? 'macOS Keychain (safeStorage)' : p.credentialSource === 'environment' ? 'ANTHROPIC_API_KEY environment variable' : 'none'}`}</p>
              {p.lastCheck && <p className="text-faint text-[0.92em]">{p.lastCheck.message} · {timeAgo(p.lastCheck.at)}</p>}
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

          <Card title="Pending approvals" className="col-span-1" actions={data.pendingApprovals.length > 0 && <Badge tone="warning">{data.pendingApprovals.length}</Badge>}>
            {data.pendingApprovals.length === 0 ? (
              <p className="text-[0.9em] text-faint">Nothing is waiting for you.</p>
            ) : (
              <ul className="space-y-2">
                {data.pendingApprovals.map((a) => (
                  <li key={a.id}>
                    <button type="button" className="flex w-full items-start gap-2 text-left" onClick={() => a.conversationId && (navigate({ name: 'chat', conversationId: a.conversationId }), void loadMessages(a.conversationId))}>
                      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                      <span className="min-w-0 flex-1 truncate font-mono text-[0.84em] text-fg">{a.summary}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Storage" className="col-span-1">
            <dl className="space-y-1.5 text-[0.9em]">
              <div className="flex justify-between"><dt className="text-muted">Data directory</dt><dd className="tabular-nums text-fg">{bytes(data.storage.dataDirBytes)}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Database</dt><dd className="tabular-nums text-fg">{bytes(data.storage.databaseBytes)}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Workspace</dt><dd className="tabular-nums text-fg">{bytes(data.storage.workspaceBytes)}</dd></div>
            </dl>
            <p className="mt-2 text-[0.78em] text-faint">Sizes are measured on disk (sampled for very large trees).</p>
          </Card>
        </div>

        <div className="grid grid-cols-2 gap-6">
          <Card title="Active tasks" actions={<Button size="sm" variant="ghost" onClick={() => navigate({ name: 'tasks' })}>All tasks</Button>}>
            {data.activeTasks.length === 0 ? <p className="text-[0.9em] text-faint">No tasks running.</p> : <TaskList tasks={data.activeTasks} />}
            {data.recentCompletedTasks.length > 0 && (
              <>
                <h4 className="mb-2 mt-4 text-[0.78em] font-semibold uppercase tracking-wider text-faint">Recently completed</h4>
                <TaskList tasks={data.recentCompletedTasks} />
              </>
            )}
          </Card>
          <Card title="Recent conversations">
            {data.recentConversations.length === 0 ? (
              <EmptyState title="No conversations yet" />
            ) : (
              <ul className="divide-y divide-line">
                {data.recentConversations.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => (navigate({ name: 'chat', conversationId: c.id }), void loadMessages(c.id))} className="flex w-full items-center gap-3 py-2 text-left hover:text-accent">
                      <MessageSquare className="size-4 shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate text-[0.9em] text-fg">{c.title}</span>
                      <span className="text-[0.78em] text-faint">{c.messageCount ?? 0} msgs · {timeAgo(c.updatedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid grid-cols-2 gap-6">
          <Card title="Recent projects" actions={<Button size="sm" variant="ghost" onClick={() => navigate({ name: 'projects' })}>All projects</Button>}>
            {data.recentProjects.length === 0 ? (
              <p className="text-[0.9em] text-faint">No projects yet. Add an existing repository or ask FRIDAY to create one.</p>
            ) : (
              <ul className="divide-y divide-line">
                {data.recentProjects.map((p2) => (
                  <li key={p2.id}>
                    <button type="button" className="flex w-full items-center gap-3 py-2 text-left" onClick={() => navigate({ name: 'projects', projectId: p2.id })}>
                      <Boxes className="size-4 text-faint" />
                      <span className="flex-1 truncate text-[0.9em] text-fg">{p2.name}</span>
                      <span className="truncate text-[0.78em] text-faint">{p2.technologies.slice(0, 3).join(' · ')}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Recent activity" actions={<Button size="sm" variant="ghost" onClick={() => navigate({ name: 'activity' })}>Activity log</Button>}>
            <ul className="space-y-1.5">
              {data.recentActivity.map((a) => (
                <li key={a.id} className="flex items-start gap-2 text-[0.84em]">
                  <StatusDot tone={a.level === 'error' ? 'danger' : a.level === 'warn' ? 'warning' : 'neutral'} />
                  <span className="min-w-0 flex-1 truncate text-muted">{a.summary}</span>
                  <span className="shrink-0 text-faint">{timeAgo(a.createdAt)}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}

function TaskList({ tasks }: { tasks: DashboardData['activeTasks'] }) {
  const { navigate } = useApp();
  return (
    <ul className="space-y-1.5">
      {tasks.map((t) => (
        <li key={t.id}>
          <button type="button" onClick={() => navigate({ name: 'tasks', taskId: t.id })} className="flex w-full items-center gap-2 text-left">
            <ListChecks className="size-4 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate text-[0.9em] text-fg">{t.title}</span>
            <Badge tone={taskTone(t.status)}>{TASK_STATUS_LABEL[t.status]}</Badge>
          </button>
        </li>
      ))}
    </ul>
  );
}
