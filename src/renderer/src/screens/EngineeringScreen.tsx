import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleDashed,
  FileCode2,
  History,
  MessageSquare,
  Play,
  RotateCcw,
  ShieldAlert,
  Square,
  TestTube2,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  ENGINEERING_STAGES,
  STAGE_LABELS,
  WORKFLOW_LABELS,
  type EngineeringDetail,
  type EngineeringSession,
  type FindingSeverity,
  type RollbackResult,
  type VerificationEntry,
  commandPrefix,
  skillCommand,
} from '@shared/engineering';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { ai } from '../lib/assistant';
import { timeAgo } from '../lib/format';
import { Badge, Button, Card, cx, EmptyState, Modal, PageHeader, Spinner } from '../components/ui';
import { Markdown } from '../components/Markdown';
import { ApprovalCard } from '../components/chat/ChatParts';

const STATUS_TONE = {
  active: 'accent',
  completed: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  interrupted: 'warning',
} as const;
const SEVERITY_TONE: Record<FindingSeverity, 'danger' | 'warning' | 'info' | 'neutral'> = {
  critical: 'danger',
  high: 'danger',
  medium: 'warning',
  low: 'info',
  info: 'neutral',
};
const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, '~');

/** [command after the chip prefix, example request] — shown as /jarvis-mode … when JARVIS is loaded. */
const EXAMPLES: Array<[string, string]> = [
  ['mode', 'the login screen crashes on an empty password — reproduce, fix and verify'],
  ['architect', 'add offline caching to the stocks API client'],
  ['investigate', 'why does the Android build fail since yesterday?'],
  ['review', 'review my uncommitted changes'],
  ['verify', 'run the tests, build and lint for this project'],
  ['swarm', 'review every module under src/ for error handling'],
  ['refactor', 'split ShortcutsScreen into smaller components without changing behaviour'],
  ['security', 'audit the PHP API for injection and exposed secrets'],
  ['blast-radius', 'what could renaming Task.finalReport break?'],
  ['why', 'why does the scheduler use a 2-hour grace window?'],
  ['reflect', 'save what we just did as a reusable skill'],
  ['mode', 'compare login and payments across the Android, iOS and Flutter apps (platform parity)'],
];

function useSessions() {
  const live = useApp((s) => s.engineering);
  const [list, setList] = useState<EngineeringSession[] | null>(null);
  const reload = useCallback(
    () =>
      void call('engineering:list')
        .then(setList)
        .catch(() => setList([])),
    [],
  );
  useEffect(() => reload(), [reload]);
  // Merge live updates (engineering_updated events) over the loaded list.
  return useMemo(() => {
    const byId = new Map((list ?? []).map((s) => [s.id, s]));
    for (const s of Object.values(live)) byId.set(s.id, s);
    return list === null ? null : [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [list, live]);
}

export function EngineeringScreen({ sessionId }: { sessionId?: string }) {
  const sessions = useSessions();
  const navigate = useApp((s) => s.navigate);
  const selected = sessionId ?? sessions?.[0]?.id;
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Engineering"
        subtitle={`${ai()} Engineering Mode: workflow, plan, agents, changes, tests and review for each engineering task. Start one in chat with /${commandPrefix(ai())}-mode.`}
      />
      {sessions === null ? (
        <div className="grid flex-1 place-items-center">
          <Spinner />
        </div>
      ) : sessions.length === 0 ? (
        <Welcome />
      ) : (
        <div className="flex min-h-0 flex-1 gap-4 px-8 pb-6">
          <aside
            className="panel w-72 shrink-0 overflow-y-auto rounded-2xl p-2"
            aria-label="Engineering sessions"
          >
            {sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => navigate({ name: 'engineering', sessionId: s.id })}
                className={cx(
                  'w-full rounded-xl px-3 py-2.5 text-left transition-colors',
                  s.id === selected ? 'bg-surface-3' : 'hover:bg-surface-3/60',
                )}
                aria-current={s.id === selected ? 'true' : undefined}
              >
                <span className="block truncate text-[0.88em] font-medium text-fg">{s.title}</span>
                <span className="mt-1 flex items-center gap-1.5 text-[0.74em] text-faint">
                  <Badge tone={STATUS_TONE[s.status]}>{s.status}</Badge>
                  {s.workflow && <span>{WORKFLOW_LABELS[s.workflow]}</span>}
                  <span className="ml-auto">{timeAgo(s.updatedAt)}</span>
                </span>
              </button>
            ))}
          </aside>
          <div className="min-w-0 flex-1 overflow-y-auto">
            {selected && <SessionView key={selected} id={selected} />}
          </div>
        </div>
      )}
    </div>
  );
}

function Welcome() {
  const navigate = useApp((s) => s.navigate);
  return (
    <div className="overflow-y-auto px-8 pb-8">
      <EmptyState icon={<Wrench className="size-5" />} title="No engineering sessions yet">
        Type one of these commands in chat. {ai()} picks the workflow, plans, delegates to specialist agents,
        runs your tests and reports with evidence.
      </EmptyState>
      <div className="mx-auto grid max-w-4xl gap-2 md:grid-cols-2" data-testid="engineering-examples">
        {EXAMPLES.map(([cmd, rest]) => (
          <div key={cmd + rest} className="panel rounded-xl px-4 py-3 text-[0.86em]">
            <span className="font-mono text-accent">{skillCommand(`friday-${cmd}`, ai())}</span>{' '}
            <span className="text-muted">{rest}</span>
          </div>
        ))}
      </div>
      <div className="mt-4 text-center">
        <Button variant="primary" onClick={() => navigate({ name: 'chat', conversationId: null })}>
          Open chat
        </Button>
      </div>
    </div>
  );
}

function SessionView({ id }: { id: string }) {
  const { navigate, toast, approvals, resolveApproval, loadMessages } = useApp();
  const liveSession = useApp((s) => s.engineering[id]);
  const [d, setD] = useState<EngineeringDetail | null>(null);
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [rollback, setRollback] = useState<RollbackResult | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      void call('engineering:get', { id })
        .then(setD)
        .catch((e) => toast(errorInfo(e).message, 'error')),
    [id, toast],
  );
  useEffect(() => load(), [load, liveSession?.updatedAt]);
  // While active, also refresh for tool output and plan changes between session updates.
  useEffect(() => {
    if (d?.session.status !== 'active') return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [d?.session.status, load]);

  if (!d) return <Spinner />;
  const s = d.session;
  const task = d.tasks.at(-1);
  const pending = approvals.filter((a) => a.taskId && s.taskIds.includes(a.taskId));
  const restorable = s.snapshots.filter((x) => !x.restoredAt && (x.snapshotFile || !x.existed)).length;
  const reached = new Set(s.stages.map((x) => x.stage));

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(false);
      load();
    }
  };

  return (
    <div className="space-y-4 pb-6" data-testid="engineering-session">
      <section className="panel rounded-2xl p-5">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-[1.25em] font-semibold text-fg">{s.title}</h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[0.82em] text-muted">
              <Badge tone={STATUS_TONE[s.status]}>{s.status}</Badge>
              <span>
                Workflow:{' '}
                <span className="text-fg">{s.workflow ? WORKFLOW_LABELS[s.workflow] : 'not chosen yet'}</span>
              </span>
              <span>
                · Stage: <span className="text-fg">{STAGE_LABELS[s.stage]}</span>
              </span>
              <span>
                · {s.taskIds.length > 1 ? `${s.taskIds.length} runs (resumed)` : 'started'}{' '}
                {timeAgo(s.createdAt)}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {s.conversationId && (
              <Button
                size="sm"
                icon={<MessageSquare className="size-3.5" />}
                onClick={() => {
                  void loadMessages(s.conversationId!);
                  navigate({ name: 'chat', conversationId: s.conversationId });
                }}
              >
                Conversation
              </Button>
            )}
            {s.status === 'active' ? (
              <Button
                size="sm"
                variant="danger"
                icon={<Square className="size-3.5" />}
                loading={busy}
                onClick={() => void act(() => call('engineering:stop', { id }))}
              >
                Stop
              </Button>
            ) : (
              s.status !== 'completed' && (
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Play className="size-3.5" />}
                  loading={busy}
                  onClick={() =>
                    void act(async () => {
                      const r = await call('engineering:resume', { id });
                      void loadMessages(r.conversationId);
                      navigate({ name: 'chat', conversationId: r.conversationId });
                    })
                  }
                >
                  Resume from checkpoint
                </Button>
              )
            )}
            {s.status !== 'active' && restorable > 0 && (
              <Button
                size="sm"
                icon={<RotateCcw className="size-3.5" />}
                onClick={() => setConfirmRollback(true)}
              >
                Roll back {restorable} file{restorable === 1 ? '' : 's'}
              </Button>
            )}
          </div>
        </div>
        <ol
          className="mt-4 grid grid-cols-6 gap-1.5 xl:grid-cols-12"
          aria-label="Pipeline"
          data-testid="pipeline"
        >
          {ENGINEERING_STAGES.map((st) => {
            const current = st === s.stage;
            return (
              <li
                key={st}
                aria-current={current ? 'step' : undefined}
                className={cx(
                  'rounded-lg border px-2 py-1.5 text-center text-[0.72em]',
                  current
                    ? 'border-accent bg-accent/15 text-fg'
                    : reached.has(st)
                      ? 'border-line-strong text-muted'
                      : 'border-line text-faint',
                )}
              >
                {STAGE_LABELS[st]}
              </li>
            );
          })}
        </ol>
        <p className="mt-3 text-[0.76em] text-faint">
          <span className="text-muted">Proposed</span> = in the plan, not done ·{' '}
          <span className="text-muted">Executed</span> = a tool ran it ·{' '}
          <span className="text-success">Verified</span> = a test/build/check FRIDAY ran exited 0.
        </p>
      </section>

      {pending.length > 0 && (
        <div className="space-y-2" data-testid="engineering-approvals">
          {pending.map((a) => (
            <ApprovalCard
              key={a.id}
              approval={a}
              onResolve={(ok, always) =>
                resolveApproval(a.id, ok, always).catch((e) => toast(errorInfo(e).message, 'error'))
              }
            />
          ))}
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Execution plan" subtitle={task?.plan.length ? undefined : 'No plan recorded yet'}>
          <ol className="space-y-1.5" data-testid="engineering-plan">
            {(task?.plan ?? []).map((p, i) => (
              <li key={i} className="flex items-start gap-2 text-[0.88em]">
                {p.status === 'done' ? (
                  <CheckCircle2 className="mt-0.5 size-4 text-success" />
                ) : p.status === 'failed' ? (
                  <XCircle className="mt-0.5 size-4 text-danger" />
                ) : (
                  <CircleDashed
                    className={cx('mt-0.5 size-4', p.status === 'in_progress' ? 'text-accent' : 'text-faint')}
                  />
                )}
                <span className={cx('flex-1', p.status === 'done' ? 'text-muted' : 'text-fg')}>
                  {p.title}
                </span>
                <span className="text-[0.78em] text-faint">
                  {p.status === 'done'
                    ? 'Executed'
                    : p.status === 'pending'
                      ? 'Proposed'
                      : p.status.replace('_', ' ')}
                </span>
              </li>
            ))}
          </ol>
        </Card>

        <Card title={`Tests & build (${d.verification.length})`}>
          <VerificationList entries={d.verification} />
        </Card>

        <Card
          title={`Agents (${s.agents.length})`}
          subtitle={s.agents.length ? undefined : 'No specialist agents used yet'}
        >
          <div className="space-y-2" data-testid="engineering-agents">
            {s.agents.map((a) => (
              <AgentRow key={a.id} agent={a} />
            ))}
          </div>
        </Card>

        <Card title={`Review findings (${s.findings.length})`}>
          {s.findings.length === 0 ? (
            <p className="text-[0.86em] text-faint">No findings recorded.</p>
          ) : (
            <ul className="space-y-2" data-testid="engineering-findings">
              {s.findings.map((f) => (
                <li key={f.id} className="rounded-lg border border-line px-3 py-2">
                  <div className="flex items-center gap-2">
                    <Badge tone={SEVERITY_TONE[f.severity]}>{f.severity}</Badge>
                    <span className="min-w-0 flex-1 truncate text-[0.88em] font-medium text-fg">
                      {f.title}
                    </span>
                    <span className="text-[0.74em] text-faint">{f.source}</span>
                  </div>
                  {f.file && (
                    <div className="mt-1 font-mono text-[0.76em] text-muted">
                      {tilde(f.file)}
                      {f.line ? `:${f.line}` : ''}
                    </div>
                  )}
                  {f.detail && <p className="mt-1 text-[0.82em] text-muted">{f.detail}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={`Files modified (${new Set(d.fileChanges.map((c) => c.path)).size})`}>
          {d.fileChanges.length === 0 ? (
            <p className="text-[0.86em] text-faint">No files changed.</p>
          ) : (
            <ul className="space-y-1" data-testid="engineering-files">
              {d.fileChanges.map((c) => {
                const snap = s.snapshots.find((x) => x.path === c.path);
                return (
                  <li key={c.id} className="flex items-center gap-2 text-[0.84em]">
                    <FileCode2 className="size-3.5 shrink-0 text-faint" />
                    <Badge>{c.kind}</Badge>
                    <span className="min-w-0 flex-1 truncate font-mono text-[0.92em] text-fg" title={c.path}>
                      {tilde(c.path)}
                    </span>
                    {c.detail && <span className="truncate text-[0.82em] text-faint">{c.detail}</span>}
                    {snap?.restoredAt && <Badge tone="info">rolled back</Badge>}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card title="Stage history">
          <ol className="space-y-1.5 text-[0.84em]">
            {[...s.stages].reverse().map((x, i) => (
              <li key={i} className="flex gap-2">
                <History className="mt-0.5 size-3.5 shrink-0 text-faint" />
                <span className="text-fg">{STAGE_LABELS[x.stage]}</span>
                {x.note && <span className="min-w-0 flex-1 truncate text-muted">— {x.note}</span>}
                <span className="ml-auto shrink-0 text-faint">{timeAgo(x.at)}</span>
              </li>
            ))}
          </ol>
        </Card>
      </div>

      <ToolLog tools={d.tools} />

      {task?.finalReport && (
        <Card title="Final report">
          <div className="prose-friday text-[0.9em]" data-testid="engineering-report">
            <Markdown text={task.finalReport} />
          </div>
        </Card>
      )}

      <Modal
        open={confirmRollback}
        onClose={() => setConfirmRollback(false)}
        title="Roll back this session?"
        footer={
          <>
            <Button onClick={() => setConfirmRollback(false)}>Cancel</Button>
            <Button
              variant="danger"
              loading={busy}
              onClick={() =>
                void act(async () => {
                  const r = await call('engineering:rollback', { id });
                  setRollback(r);
                  setConfirmRollback(false);
                  toast(`Rolled back: ${r.restored.length} restored, ${r.removed.length} removed`, 'success');
                })
              }
            >
              Roll back
            </Button>
          </>
        }
      >
        <p className="text-[0.9em] text-muted">
          Files this session changed go back to how they were before it started. Files it created are moved to
          FRIDAY’s trash (exports/trash), not deleted. Any edits you made to those files since will be
          replaced.
        </p>
        <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto font-mono text-[0.8em] text-fg">
          {s.snapshots
            .filter((x) => !x.restoredAt)
            .map((x) => (
              <li key={x.path}>
                {x.existed ? (x.snapshotFile ? 'restore ' : 'can’t restore ') : 'remove  '}
                {tilde(x.path)}
              </li>
            ))}
        </ul>
      </Modal>
      {rollback && rollback.skipped.length > 0 && (
        <Card title="Not rolled back">
          <ul className="text-[0.84em] text-muted">
            {rollback.skipped.map((x) => (
              <li key={x.path}>
                {tilde(x.path)} — {x.reason}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function VerificationList({ entries }: { entries: VerificationEntry[] }) {
  if (!entries.length)
    return (
      <p className="text-[0.86em] text-warning">
        No test, build, lint or typecheck command has run — nothing is verified yet.
      </p>
    );
  const lastBuild = [...entries].reverse().find((e) => e.kind === 'build');
  const lastTest = [...entries].reverse().find((e) => e.kind === 'test');
  return (
    <>
      <div className="mb-2 flex flex-wrap gap-2 text-[0.8em]" data-testid="build-status">
        <Badge tone={!lastTest ? 'neutral' : lastTest.status === 'verified' ? 'success' : 'danger'}>
          Tests: {lastTest ? lastTest.status : 'not run'}
        </Badge>
        <Badge tone={!lastBuild ? 'neutral' : lastBuild.status === 'verified' ? 'success' : 'danger'}>
          Build: {lastBuild ? lastBuild.status : 'not run'}
        </Badge>
      </div>
      <ul className="space-y-1" data-testid="engineering-verification">
        {entries.map((v) => (
          <li key={v.executionId} className="flex items-center gap-2 text-[0.84em]">
            {v.status === 'verified' ? (
              <CheckCircle2 className="size-4 text-success" />
            ) : v.status === 'failed' ? (
              <XCircle className="size-4 text-danger" />
            ) : (
              <TestTube2 className="size-4 text-faint" />
            )}
            <span className="w-16 shrink-0 text-faint">{v.kind}</span>
            <code className="min-w-0 flex-1 truncate font-mono text-[0.9em] text-fg">{v.command}</code>
            <span
              className={cx(
                'shrink-0 tabular-nums',
                v.status === 'verified'
                  ? 'text-success'
                  : v.status === 'failed'
                    ? 'text-danger'
                    : 'text-faint',
              )}
            >
              {v.status === 'verified' ? 'Verified' : v.status === 'failed' ? 'Failed' : 'Not run'}
              {v.exitCode !== null ? ` · exit ${v.exitCode}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function AgentRow({ agent: a }: { agent: EngineeringSession['agents'][number] }) {
  const [open, setOpen] = useState(false);
  const tone = {
    queued: 'neutral',
    running: 'accent',
    done: 'success',
    failed: 'danger',
    cancelled: 'neutral',
  } as const;
  return (
    <div className="rounded-lg border border-line">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
        aria-expanded={open}
      >
        {open ? (
          <ChevronDown className="size-3.5 text-faint" />
        ) : (
          <ChevronRight className="size-3.5 text-faint" />
        )}
        <Bot className="size-4 text-accent" />
        <span className="text-[0.88em] font-medium capitalize text-fg">{a.role}</span>
        <Badge tone={tone[a.status]}>{a.status}</Badge>
        <span className="text-[0.76em] text-faint">{a.parallel ? 'parallel' : 'sequential'}</span>
        <span className="ml-auto text-[0.76em] text-faint">{a.toolCalls} tool calls</span>
      </button>
      {open && (
        <div className="border-t border-line px-3 py-2 text-[0.84em]">
          <p className="text-muted">
            <span className="text-faint">Brief:</span> {a.brief}
          </p>
          {a.files.length > 0 && (
            <p className="mt-1 font-mono text-[0.9em] text-muted">Owns: {a.files.map(tilde).join(', ')}</p>
          )}
          {a.error && <p className="mt-1 text-danger">{a.error}</p>}
          {a.summary && (
            <div className="prose-friday mt-2">
              <Markdown text={a.summary} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ToolLog({ tools }: { tools: EngineeringDetail['tools'] }) {
  const [open, setOpen] = useState(false);
  return (
    <Card
      title={`Tool execution log (${tools.length})`}
      actions={
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show'}
        </Button>
      }
    >
      {open && (
        <ul className="space-y-1 text-[0.82em]" data-testid="engineering-tools">
          {tools.map((t) => (
            <li key={t.id} className="flex items-center gap-2">
              {t.status === 'succeeded' ? (
                <CheckCircle2 className="size-3.5 text-success" />
              ) : t.status === 'failed' ? (
                <XCircle className="size-3.5 text-danger" />
              ) : t.status === 'denied' ? (
                <ShieldAlert className="size-3.5 text-warning" />
              ) : (
                <CircleDashed className="size-3.5 text-faint" />
              )}
              <span className="w-32 shrink-0 font-mono text-muted">{t.tool}</span>
              <span className="min-w-0 flex-1 truncate text-fg">{JSON.stringify(t.input).slice(0, 160)}</span>
              {t.exitCode !== null && <span className="text-faint">exit {t.exitCode}</span>}
              <span className="text-faint">{t.status}</span>
            </li>
          ))}
        </ul>
      )}
      {!open && (
        <p className="text-[0.84em] text-faint">
          Every tool call in this session, in order, with status and exit codes (also in Activity).
        </p>
      )}
    </Card>
  );
}
