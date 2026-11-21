import { useCallback, useEffect, useState } from 'react';
import { ai } from '../lib/assistant';
import { ListChecks, Square } from 'lucide-react';
import type { Task, TaskDetail, TaskStatus } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { dateTime, duration, riskTone, taskTone, TASK_STATUS_LABEL, timeAgo } from '../lib/format';
import { Badge, Button, Card, Collapsible, cx, EmptyState, ErrorBanner, PageHeader, Spinner } from '../components/ui';
import { Markdown } from '../components/Markdown';
import { TaskProgress } from '../components/chat/ChatParts';

const FILTERS: Array<{ id: string; label: string }> = [
  { id: '', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'awaiting_approval', label: 'Awaiting approval' },
  { id: 'completed', label: 'Completed' },
  { id: 'failed', label: 'Failed' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'interrupted', label: 'Interrupted' },
];

export function TasksScreen({ taskId }: { taskId?: string }) {
  const { navigate, live, toast, loadMessages } = useApp();
  const [filter, setFilter] = useState('');
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [limit, setLimit] = useState(50);
  const [detail, setDetail] = useState<TaskDetail | null>(null);

  const load = useCallback(async () => {
    setTasks(await call('tasks:list', { status: filter || undefined, limit }));
  }, [filter, limit]);

  const liveCount = Object.keys(live).length;
  useEffect(() => {
    void load();
  }, [load, liveCount]);

  useEffect(() => {
    if (!taskId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    const fetchDetail = () =>
      call('tasks:get', { id: taskId })
        .then((d) => !cancelled && setDetail(d))
        .catch((e) => toast(errorInfo(e).message, 'error'));
    void fetchDetail();
    const t = setInterval(fetchDetail, 3000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [taskId, toast]);

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Tasks" subtitle="Every tool-using request becomes a tracked task with its plan, tool activity, file changes and approvals." />
      <div className="flex min-h-0 flex-1">
        <div className="w-[420px] shrink-0 overflow-y-auto border-r border-line">
          <div className="flex flex-wrap gap-1.5 border-b border-line p-3">
            {FILTERS.map((f) => (
              <button type="button" key={f.id} onClick={() => setFilter(f.id)} className={cx('rounded-md px-2 py-1 text-[0.8em]', filter === f.id ? 'soft-accent text-accent' : 'text-muted hover:bg-surface-2')}>
                {f.label}
              </button>
            ))}
          </div>
          {!tasks ? (
            <div className="p-6"><Spinner /></div>
          ) : tasks.length === 0 ? (
            <EmptyState icon={<ListChecks className="size-5" />} title="No tasks">When {ai()} uses tools to do work for you, the task appears here.</EmptyState>
          ) : (
            <ul>
              {tasks.map((t) => (
                <li key={t.id}>
                  <button type="button" onClick={() => navigate({ name: 'tasks', taskId: t.id })} className={cx('w-full border-b border-line px-4 py-3 text-left hover:bg-surface-2', t.id === taskId && 'bg-surface-2')}>
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-[0.92em] text-fg">{t.title}</span>
                      <Badge tone={taskTone(t.status)}>{TASK_STATUS_LABEL[t.status]}</Badge>
                    </div>
                    <div className="mt-1 flex gap-3 text-[0.76em] text-faint">
                      <span>{timeAgo(t.createdAt)}</span>
                      <span>{t.iterations} steps</span>
                      {t.plan.length > 0 && <span>{Math.round(t.progress * 100)}%</span>}
                      <span className="font-mono">{t.id.slice(-8)}</span>
                    </div>
                  </button>
                </li>
              ))}
              {tasks.length >= limit && (
                <li className="p-3 text-center">
                  <Button size="sm" variant="ghost" onClick={() => setLimit(limit + 50)}>Load more</Button>
                </li>
              )}
            </ul>
          )}
        </div>

        <div className="min-w-0 flex-1 overflow-y-auto p-8">
          {!taskId ? (
            <EmptyState title="Select a task">Task details include the plan, every tool call with its output, file changes, approvals and the final report.</EmptyState>
          ) : !detail ? (
            <Spinner />
          ) : (
            <TaskDetailView
              detail={detail}
              onCancel={async () => {
                await call('tasks:cancel', { id: detail.task.id });
                toast('Cancellation requested', 'info');
              }}
              onOpenConversation={() => {
                if (detail.task.conversationId) {
                  navigate({ name: 'chat', conversationId: detail.task.conversationId });
                  void loadMessages(detail.task.conversationId);
                }
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function TaskDetailView({ detail, onCancel, onOpenConversation }: { detail: TaskDetail; onCancel: () => void; onOpenConversation: () => void }) {
  const { task, tools, fileChanges, approvals } = detail;
  const active: TaskStatus[] = ['pending', 'running', 'awaiting_approval'];
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-[1.2em] font-semibold text-fg">{task.title}</h2>
            <Badge tone={taskTone(task.status)}>{TASK_STATUS_LABEL[task.status]}</Badge>
          </div>
          <p className="mt-1 text-[0.82em] text-faint">
            <span className="font-mono">{task.id}</span> · started {dateTime(task.startedAt)} · {duration(task.startedAt, task.finishedAt)} · {task.iterations} model steps · {task.retryCount} retries
          </p>
        </div>
        <div className="flex gap-2">
          {task.conversationId && <Button size="sm" onClick={onOpenConversation}>Open conversation</Button>}
          {active.includes(task.status) && (
            <Button size="sm" variant="danger" icon={<Square className="size-3 fill-current" />} onClick={onCancel}>
              Cancel task
            </Button>
          )}
        </div>
      </div>
      {task.error && <ErrorBanner error={task.error} />}
      {task.plan.length > 0 && <TaskProgress task={task} />}

      <Card title={`Tool activity (${tools.length})`} padded={false}>
        {tools.length === 0 ? (
          <p className="p-4 text-[0.9em] text-faint">No tool calls recorded.</p>
        ) : (
          <ul className="divide-y divide-line">
            {tools.map((t) => (
              <li key={t.id} className="px-4 py-2.5">
                <Collapsible
                  title={
                    <span className="flex items-center gap-2">
                      <Badge tone={t.status === 'succeeded' ? 'success' : t.status === 'failed' || t.status === 'denied' ? 'danger' : 'neutral'}>{t.status}</Badge>
                      <span className="font-mono text-fg">{t.tool}</span>
                      {t.risk !== 'read' && <Badge tone={riskTone(t.risk)}>{t.risk}</Badge>}
                      {t.exitCode != null && <span className="text-faint">exit {t.exitCode}</span>}
                      <span className="ml-auto text-faint">{t.durationMs != null ? `${(t.durationMs / 1000).toFixed(1)}s` : ''}</span>
                    </span>
                  }
                >
                  <div className="space-y-2">
                    <pre className="max-h-40 overflow-auto rounded-md bg-surface-3 p-2 font-mono text-[0.78em] text-muted whitespace-pre-wrap">{JSON.stringify(t.input, null, 2)}</pre>
                    {t.error && <p className="text-[0.85em] text-danger">{t.error}</p>}
                    {t.output && <pre className="max-h-80 overflow-auto rounded-md bg-code p-2.5 font-mono text-[0.78em] text-[#c3ccdb] whitespace-pre-wrap">{t.output}</pre>}
                  </div>
                </Collapsible>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="grid grid-cols-2 gap-5">
        <Card title={`File changes (${fileChanges.length})`}>
          {fileChanges.length === 0 ? (
            <p className="text-[0.9em] text-faint">No files changed.</p>
          ) : (
            <ul className="space-y-1 text-[0.84em]">
              {fileChanges.map((c) => (
                <li key={c.id} className="flex gap-2">
                  <Badge tone={c.kind === 'deleted' ? 'danger' : c.kind === 'created' ? 'success' : 'accent'}>{c.kind}</Badge>
                  <span className="min-w-0 truncate font-mono text-muted" title={c.path}>{c.path}</span>
                  {c.detail && <span className="shrink-0 text-faint">{c.detail}</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title={`Approvals (${approvals.length})`}>
          {approvals.length === 0 ? (
            <p className="text-[0.9em] text-faint">No approvals were needed.</p>
          ) : (
            <ul className="space-y-1.5 text-[0.84em]">
              {approvals.map((a) => (
                <li key={a.id} className="flex items-start gap-2">
                  <Badge tone={a.status === 'approved' ? 'success' : a.status === 'pending' ? 'warning' : 'danger'}>{a.status}</Badge>
                  <span className="font-mono text-muted">{a.summary}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {task.finalReport && (
        <Card title="Final report">
          <Markdown text={task.finalReport} />
        </Card>
      )}
    </div>
  );
}
