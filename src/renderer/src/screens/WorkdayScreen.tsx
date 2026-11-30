import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  CalendarDays,
  CheckCircle2,
  ExternalLink,
  MessageSquare,
  Pencil,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  STATUS_LABEL,
  type Briefing,
  type ConnectionStatus,
  type EndOfDayReport,
  type Evidence,
  type WorkItem,
  type WorkMeeting,
  type WorkMessage,
  type WorkPriority,
  type WorkSearchAnswer,
  type WorkSource,
  type WorkTask,
  type WorkTaskStatus,
} from '@shared/workday';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { ai } from '../lib/assistant';
import { timeAgo } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  cx,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Segmented,
  Select,
  Spinner,
  Toggle,
} from '../components/ui';

type Tab = 'briefing' | 'tasks' | 'meetings' | 'slack' | 'pending' | 'timeline' | 'ask' | 'connections';
const STATUSES: WorkTaskStatus[] = ['new', 'in_progress', 'waiting', 'blocked', 'completed', 'cancelled'];
const OPEN: WorkTaskStatus[] = ['new', 'in_progress', 'waiting', 'blocked'];
const ASK_EXAMPLES = [
  'What tasks were assigned to me today?',
  'What deadlines do I have this week?',
  'Which Slack messages require my response?',
  'What did I promise during the last team meeting?',
  'What tasks are still pending from last week?',
  'Who is blocking my current tasks?',
];
const fmtDate = (d: string) =>
  new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
const fmtTime = (d: string) =>
  new Date(d).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

function useWorkday() {
  const tick = useApp((s) => s.workdayTick);
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const reload = useCallback(
    () =>
      void call('workday:status')
        .then(setStatus)
        .catch(() => undefined),
    [],
  );
  useEffect(() => reload(), [reload, tick]);
  return { status, setStatus, reload, tick };
}

export function WorkdayScreen() {
  const { toast } = useApp();
  const { status, setStatus, tick } = useWorkday();
  const connected = !!status && (status.slack.connected || status.google.connected);
  const [tab, setTab] = useState<Tab>('briefing');
  const [syncing, setSyncing] = useState(false);
  useEffect(() => {
    if (status && !connected) setTab('connections');
  }, [status, connected]);

  const sync = async () => {
    setSyncing(true);
    try {
      setStatus(await call('workday:sync'));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Workday"
        subtitle={`${ai()} reads your Slack and Google Calendar/Meet (read-only), finds what you owe people — with the exact words as evidence — and briefs you. It never posts, replies or changes anything there.`}
        actions={
          connected && (
            <>
              <span className="text-[0.78em] text-faint">
                {status?.syncing || syncing
                  ? 'Syncing…'
                  : `Synced ${timeAgo(status?.slack.lastSyncAt ?? status?.google.lastSyncAt ?? '') || 'never'}`}
              </span>
              <Button
                size="sm"
                icon={<RefreshCw className="size-3.5" />}
                loading={syncing}
                onClick={() => void sync()}
              >
                Sync now
              </Button>
            </>
          )
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-8 pb-6">
        <Segmented
          label="Workday view"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'briefing', label: 'Briefing' },
            { value: 'tasks', label: 'My tasks' },
            { value: 'meetings', label: 'Meetings' },
            { value: 'slack', label: 'Slack' },
            { value: 'pending', label: 'Pending responses' },
            { value: 'timeline', label: 'Timeline' },
            { value: 'ask', label: `Ask ${ai()}` },
            { value: 'connections', label: 'Connections' },
          ]}
        />
        {status?.pendingExtraction ? (
          <p className="text-[0.78em] text-warning">
            {status.pendingExtraction} message(s)/meeting(s) waiting to be read — connect Claude in Settings →
            AI so {ai()} can extract tasks.
          </p>
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === 'briefing' && <BriefingTab tick={tick} />}
          {tab === 'tasks' && <TasksTab tick={tick} />}
          {tab === 'meetings' && <MeetingsTab tick={tick} />}
          {tab === 'slack' && <SlackTab tick={tick} />}
          {tab === 'pending' && <TasksTab tick={tick} preset="pending" />}
          {tab === 'timeline' && <TimelineTab tick={tick} />}
          {tab === 'ask' && <AskTab />}
          {tab === 'connections' && <ConnectionsTab status={status} onStatus={setStatus} />}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- evidence + task card

function EvidenceList({ evidence }: { evidence: Evidence[] }) {
  return (
    <ul className="mt-2 space-y-1.5" data-testid="evidence">
      {evidence.map((e, i) => (
        <li
          key={i}
          className="rounded-lg border-l-2 border-accent/50 bg-surface-3/40 px-3 py-1.5 text-[0.82em]"
        >
          <span className="text-fg">“{e.quote}”</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.88em] text-faint">
            <span>
              {e.speaker ?? 'someone'} · {e.sourceType === 'slack' ? e.where : `meeting “${e.where}”`}
              {e.position ? ` at ${e.position}` : ''} · {fmtDate(e.at)}
            </span>
            {e.url && (
              <button
                type="button"
                className="inline-flex items-center gap-1 text-accent hover:underline"
                onClick={() => void call('app:openExternal', { url: e.url! })}
              >
                <ExternalLink className="size-3" /> Open in {e.sourceType === 'slack' ? 'Slack' : 'Calendar'}
              </button>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function TaskCard({ task, onChange }: { task: WorkTask; onChange: (t: WorkTask) => void }) {
  const { toast, navigate, loadMessages } = useApp();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<'reply' | 'chat' | null>(null);
  const [reply, setReply] = useState<{ draft: string; channel: string; permalink: string | null } | null>(
    null,
  );
  const [draft, setDraft] = useState({
    title: task.title,
    deadline: task.deadline ?? '',
    priority: task.priority,
  });
  const hasSlack = task.evidence.some((e) => e.sourceType === 'slack');
  const draftReply = async () => {
    setBusy('reply');
    try {
      const r = await call('workday:draftReply', { id: task.id });
      if (r) setReply(r);
      else toast('Connect Claude in Settings → AI to draft replies.', 'info');
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const toChat = async () => {
    setBusy('chat');
    try {
      const { conversationId } = await call('workday:toChat', { id: task.id });
      await loadMessages(conversationId);
      navigate({ name: 'chat', conversationId });
    } catch (e) {
      toast(errorInfo(e).message, 'error');
      setBusy(null);
    }
  };
  const today = new Date().toISOString().slice(0, 10);
  const overdue = task.deadline && task.deadline < today && OPEN.includes(task.status);
  const update = (
    patch: Parameters<typeof call<'workday:updateTask'>>[1] extends infer R
      ? Omit<NonNullable<R>, 'id'>
      : never,
  ) =>
    call('workday:updateTask', { id: task.id, ...patch })
      .then(onChange)
      .catch((e) => toast(errorInfo(e).message, 'error'));
  return (
    <div
      className={cx('panel rounded-xl px-4 py-3', task.review === 'dismissed' && 'opacity-50')}
      data-testid="work-task"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOpen(!open)}
              className="text-left font-medium text-fg hover:underline"
            >
              {task.title}
            </button>
            <Badge>{task.kind}</Badge>
            <Badge tone={task.assignment === 'explicit' ? 'success' : 'warning'}>
              {task.assignment === 'explicit' ? 'assigned to you' : 'inferred'}
            </Badge>
            {task.review === 'proposed' && <Badge tone="info">to review</Badge>}
            {task.priority === 'high' && <Badge tone="danger">high</Badge>}
            {task.flags.includes('deadline_conflict') && <Badge tone="warning">deadlines differ</Badge>}
            {task.flags.includes('reassigned') && <Badge tone="warning">assignment changed</Badge>}
          </div>
          <p className="mt-0.5 text-[0.8em] text-muted">
            {task.assigner ? `From ${task.assigner} · ` : ''}
            {task.sourceType === 'slack' ? 'Slack' : 'Meeting'}
            {task.evidence.some((e) => e.sourceType !== task.sourceType) ? ' + more' : ''} ·{' '}
            {Math.round(task.confidence * 100)}% confidence
            {task.deadline && (
              <span className={cx(overdue ? 'text-danger' : 'text-fg')}>
                {' · '}due {fmtDate(task.deadline)}
                {task.deadlineText ? ` (“${task.deadlineText}”)` : ''}
              </span>
            )}
          </p>
          {task.related.length > 0 && (
            <p className="mt-0.5 text-[0.78em] text-warning">
              Also said:{' '}
              {task.related
                .map((r) => `${r.deadline ?? '?'}${r.deadlineText ? ` (“${r.deadlineText}”)` : ''}`)
                .join(', ')}
            </p>
          )}
        </div>
        <Select
          value={task.status}
          onChange={(e) => void update({ status: e.target.value as WorkTaskStatus })}
          aria-label={`Status of ${task.title}`}
          className="h-8 w-44 shrink-0"
        >
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]}
            </option>
          ))}
        </Select>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {task.review !== 'confirmed' && (
          <Button
            size="sm"
            icon={<CheckCircle2 className="size-3.5" />}
            onClick={() => void update({ review: 'confirmed' })}
          >
            Confirm
          </Button>
        )}
        {task.review !== 'dismissed' && (
          <Button
            size="sm"
            variant="ghost"
            icon={<X className="size-3.5" />}
            onClick={() => void update({ review: 'dismissed' })}
          >
            Not mine / dismiss
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={<Pencil className="size-3.5" />}
          onClick={() => setEditing(true)}
        >
          Edit
        </Button>
        {hasSlack && task.kind === 'request' && (
          <Button
            size="sm"
            variant="ghost"
            icon={<MessageSquare className="size-3.5" />}
            loading={busy === 'reply'}
            onClick={() => void draftReply()}
          >
            Draft reply
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={<Sparkles className="size-3.5" />}
          loading={busy === 'chat'}
          onClick={() => void toChat()}
          title={`Hand this to ${ai()} as an engineering task`}
        >
          Do with {ai()}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
          {open ? 'Hide evidence' : `Evidence (${task.evidence.length})`}
        </Button>
      </div>
      {reply && (
        <div
          className="mt-2 rounded-lg border border-accent/30 bg-accent/[0.05] p-3"
          data-testid="reply-draft"
        >
          <div className="mb-1 flex items-center gap-2 text-[0.78em] text-faint">
            <Badge tone="accent">Draft — not sent</Badge>
            <span>to #{reply.channel}</span>
            <button
              type="button"
              className="ml-auto text-accent hover:underline"
              onClick={() =>
                void call('app:copy', { text: reply.draft }).then(() => toast('Copied', 'success'))
              }
            >
              Copy
            </button>
            {reply.permalink && (
              <button
                type="button"
                className="text-accent hover:underline"
                onClick={() => void call('app:openExternal', { url: reply.permalink! })}
              >
                Open in Slack
              </button>
            )}
            <button type="button" className="text-faint hover:text-fg" onClick={() => setReply(null)}>
              ✕
            </button>
          </div>
          <p className="whitespace-pre-wrap text-[0.88em] text-fg">{reply.draft}</p>
          <p className="mt-1 text-[0.74em] text-faint">
            Edit it in Slack before sending — {ai()} never posts for you.
          </p>
        </div>
      )}
      {open && <EvidenceList evidence={task.evidence} />}
      <Modal
        open={editing}
        onClose={() => setEditing(false)}
        title="Edit task"
        footer={
          <>
            <Button onClick={() => setEditing(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                setEditing(false);
                void update({
                  title: draft.title,
                  deadline: draft.deadline || null,
                  priority: draft.priority,
                  ...(task.flags.includes('deadline_conflict') && draft.deadline !== task.deadline
                    ? { clearFlag: 'deadline_conflict' as const }
                    : {}),
                });
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="Title">
            <Input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          </Field>
          <Field label="Deadline">
            <Input
              type="date"
              value={draft.deadline}
              onChange={(e) => setDraft({ ...draft, deadline: e.target.value })}
              aria-label="Deadline"
            />
          </Field>
          <Field label="Priority">
            <Select
              value={draft.priority}
              onChange={(e) => setDraft({ ...draft, priority: e.target.value as WorkPriority })}
            >
              <option value="high">High</option>
              <option value="normal">Normal</option>
              <option value="low">Low</option>
            </Select>
          </Field>
        </div>
      </Modal>
    </div>
  );
}

function TaskList({
  tasks,
  empty,
  onChange,
}: {
  tasks: WorkTask[];
  empty: string;
  onChange: (t: WorkTask) => void;
}) {
  if (!tasks.length) return <p className="py-2 text-[0.84em] text-faint">{empty}</p>;
  return (
    <div className="space-y-2">
      {tasks.map((t) => (
        <TaskCard key={t.id} task={t} onChange={onChange} />
      ))}
    </div>
  );
}

function ItemList({ items, empty }: { items: WorkItem[]; empty: string }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!items.length) return <p className="py-2 text-[0.84em] text-faint">{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {items.map((i) => (
        <li key={i.id} className="text-[0.86em]">
          <button
            type="button"
            onClick={() => setOpen(open === i.id ? null : i.id)}
            className="flex items-center gap-2 text-left hover:underline"
          >
            <Badge tone={i.kind === 'blocker' ? 'danger' : i.kind === 'decision' ? 'success' : 'neutral'}>
              {i.kind}
            </Badge>
            <span className="text-fg">{i.title}</span>
          </button>
          {open === i.id && <EvidenceList evidence={i.evidence} />}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- tabs

function BriefingTab({ tick }: { tick: number }) {
  const { toast } = useApp();
  const [b, setB] = useState<Briefing | null>(null);
  const [eod, setEod] = useState<EndOfDayReport | null>(null);
  const [writing, setWriting] = useState(false);
  const load = useCallback(
    () =>
      void call('workday:briefing', {})
        .then(setB)
        .catch((e) => toast(errorInfo(e).message, 'error')),
    [toast],
  );
  useEffect(() => load(), [load, tick]);
  const replace = (t: WorkTask) => load() ?? t;
  if (!b) return <Spinner />;
  const write = async (kind: 'morning' | 'eod') => {
    setWriting(true);
    try {
      if (kind === 'morning') setB(await call('workday:briefing', { withSummary: true }));
      else setEod(await call('workday:endOfDay', { withSummary: true }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setWriting(false);
    }
  };
  return (
    <div className="space-y-4" data-testid="work-briefing">
      <Card
        title={`Briefing · ${fmtDate(b.date)}`}
        actions={
          <>
            <Button
              size="sm"
              icon={<Sparkles className="size-3.5" />}
              loading={writing}
              onClick={() => void write('morning')}
            >
              Write morning briefing
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void write('eod')}>
              End-of-day report
            </Button>
          </>
        }
      >
        {b.summary ? (
          <div>
            <Badge tone="accent">AI summary — from the items below only</Badge>
            <p className="mt-2 text-[0.92em] text-fg" data-testid="briefing-summary">
              {b.summary}
            </p>
          </div>
        ) : (
          <p className="text-[0.86em] text-muted">
            {b.top.length
              ? `${b.top.length} priorities, ${b.overdue.length} overdue, ${b.dueToday.length} due today, ${b.meetingsToday.length} meetings.`
              : 'Nothing found yet. Sync, or connect Slack/Google in Connections.'}
            {b.needsReview ? ` ${b.needsReview} extracted task(s) to review.` : ''}
          </p>
        )}
        {eod && (
          <div className="mt-3 rounded-lg border border-line p-3 text-[0.86em]" data-testid="eod-report">
            <div className="font-medium text-fg">End of day</div>
            {eod.summary && (
              <p className="mt-1 text-muted">
                {eod.summary} <Badge tone="accent">AI</Badge>
              </p>
            )}
            <p className="mt-1 text-muted">
              Completed {eod.completed.length} · still open {eod.pending.length} · new commitments{' '}
              {eod.newCommitments.length}
            </p>
          </div>
        )}
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Most important today">
          <TaskList tasks={b.top} empty="No open tasks." onChange={replace} />
        </Card>
        <Card title={`Overdue (${b.overdue.length}) · due today (${b.dueToday.length})`}>
          <TaskList
            tasks={[...b.overdue, ...b.dueToday.filter((t) => !b.overdue.includes(t))]}
            empty="Nothing overdue or due today."
            onChange={replace}
          />
        </Card>
        <Card title={`Meetings today (${b.meetingsToday.length})`}>
          {b.meetingsToday.length ? (
            <ul className="space-y-1 text-[0.86em]">
              {b.meetingsToday.map((m) => (
                <li key={m.id} className="flex gap-2">
                  <span className="w-14 shrink-0 tabular-nums text-faint">{fmtTime(m.startAt)}</span>
                  <span className="text-fg">{m.title}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.84em] text-faint">No meetings today.</p>
          )}
        </Card>
        <Card title="Upcoming deadlines (7 days)">
          <TaskList tasks={b.upcoming} empty="No deadlines this week." onChange={replace} />
        </Card>
        <Card title="Assigned in meetings">
          <TaskList tasks={b.fromMeetings} empty="No tasks from recent meetings." onChange={replace} />
        </Card>
        <Card title="Waiting for your reply">
          <TaskList tasks={b.awaitingResponse} empty="Nobody is waiting on you." onChange={replace} />
        </Card>
        <Card title="Blockers and dependencies">
          <ItemList items={b.blockers} empty="No blockers found." />
        </Card>
        <Card title="Important Slack discussions">
          <ItemList items={b.importantSlack} empty="Nothing notable." />
        </Card>
        <Card title="Unfinished from yesterday">
          <TaskList tasks={b.unfinishedYesterday} empty="Nothing left over." onChange={replace} />
        </Card>
        <Card title="Meeting summaries">
          <MeetingList meetings={b.meetingSummaries} />
        </Card>
      </div>
    </div>
  );
}

function TasksTab({ tick, preset }: { tick: number; preset?: 'pending' }) {
  const [tasks, setTasks] = useState<WorkTask[] | null>(null);
  const [status, setStatus] = useState<'open' | WorkTaskStatus | 'all'>('open');
  const [source, setSource] = useState<WorkSource | ''>('');
  const [priority, setPriority] = useState<WorkPriority | ''>('');
  const [person, setPerson] = useState('');
  const [since, setSince] = useState('');
  const [review, setReview] = useState<'active' | 'proposed' | 'dismissed'>('active');
  const load = useCallback(
    () =>
      void call('workday:tasks', {
        status: status === 'open' ? OPEN : status === 'all' ? undefined : [status],
        review: review === 'active' ? ['proposed', 'confirmed'] : [review],
        source: source || undefined,
        priority: priority || undefined,
        person: person || undefined,
        since: since ? new Date(since).toISOString() : undefined,
      }).then((ts) => setTasks(preset === 'pending' ? ts.filter((t) => t.kind === 'request') : ts)),
    [status, source, priority, person, since, review, preset],
  );
  useEffect(() => load(), [load, tick]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" data-testid="task-filters">
        <div className="w-36">
          <Select
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
            aria-label="Status filter"
            className="h-8"
          >
            <option value="open">Open</option>
            <option value="all">All statuses</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </Select>
        </div>
        <div className="w-32">
          <Select
            value={source}
            onChange={(e) => setSource(e.target.value as WorkSource | '')}
            aria-label="Source filter"
            className="h-8"
          >
            <option value="">All sources</option>
            <option value="slack">Slack</option>
            <option value="meet">Meetings</option>
          </Select>
        </div>
        <div className="w-32">
          <Select
            value={priority}
            onChange={(e) => setPriority(e.target.value as WorkPriority | '')}
            aria-label="Priority filter"
            className="h-8"
          >
            <option value="">Any priority</option>
            <option value="high">High</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
          </Select>
        </div>
        <div className="w-36">
          <Select
            value={review}
            onChange={(e) => setReview(e.target.value as typeof review)}
            aria-label="Review filter"
            className="h-8"
          >
            <option value="active">Active</option>
            <option value="proposed">To review</option>
            <option value="dismissed">Dismissed</option>
          </Select>
        </div>
        <Input
          value={person}
          onChange={(e) => setPerson(e.target.value)}
          placeholder="Person"
          aria-label="Person filter"
          className="h-8 w-36"
        />
        <label className="flex items-center gap-1.5 text-[0.8em] text-muted">
          Since{' '}
          <input
            type="date"
            value={since}
            onChange={(e) => setSince(e.target.value)}
            aria-label="Since"
            className="h-8 rounded-lg border border-line bg-surface px-2 text-fg"
          />
        </label>
      </div>
      {!tasks ? (
        <Spinner />
      ) : (
        <TaskList
          tasks={tasks}
          empty={preset === 'pending' ? 'Nobody is waiting on your reply.' : 'No tasks match.'}
          onChange={() => load()}
        />
      )}
    </div>
  );
}

function MeetingList({ meetings }: { meetings: WorkMeeting[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!meetings.length) return <p className="text-[0.84em] text-faint">No meetings.</p>;
  return (
    <ul className="space-y-2" data-testid="meetings">
      {meetings.map((m) => (
        <li key={m.id} className="rounded-lg border border-line px-3 py-2">
          <button
            type="button"
            className="flex w-full items-center gap-2 text-left"
            onClick={() => setOpen(open === m.id ? null : m.id)}
          >
            <CalendarDays className="size-4 text-accent" />
            <span className="min-w-0 flex-1 truncate text-[0.9em] font-medium text-fg">{m.title}</span>
            <span className="text-[0.76em] text-faint">
              {fmtDate(m.startAt)} {fmtTime(m.startAt)}
            </span>
            {m.transcriptStatus === 'available' && m.analysis ? (
              <Badge tone="success">analyzed</Badge>
            ) : m.transcriptStatus === 'pending' ? (
              <Badge>transcript pending</Badge>
            ) : m.transcriptStatus === 'not_meet' ? (
              <Badge>no Meet</Badge>
            ) : (
              <Badge tone="warning">not analyzed</Badge>
            )}
          </button>
          {open === m.id && (
            <div className="mt-2 space-y-2 text-[0.84em]">
              <p className="text-faint">
                {m.participants.length ? `With ${m.participants.slice(0, 8).join(', ')}` : ''}
                {m.htmlLink && (
                  <button
                    type="button"
                    className="ml-2 text-accent hover:underline"
                    onClick={() => void call('app:openExternal', { url: m.htmlLink! })}
                  >
                    Open in Calendar
                  </button>
                )}
              </p>
              {!m.analysis ? (
                <p className="text-warning">
                  {m.transcriptStatus === 'not_meet'
                    ? 'Not a Google Meet meeting — nothing to analyze.'
                    : m.transcriptStatus === 'pending'
                      ? 'The transcript isn’t available yet.'
                      : 'Not analyzed: no transcript is available for this meeting (transcription off, or not shared with you). Nothing is summarized without one.'}
                </p>
              ) : (
                <>
                  {(['points', 'decisions', 'questions'] as const).map((k) =>
                    m.analysis![k].length ? (
                      <div key={k}>
                        <div className="text-[0.86em] font-medium capitalize text-fg">
                          {k === 'points' ? 'Discussion' : k === 'questions' ? 'Open questions' : 'Decisions'}
                        </div>
                        <ul className="space-y-1">
                          {m.analysis![k].map((p, i) => (
                            <li key={i}>
                              <span className="text-muted">• {p.text}</span>
                              <EvidenceList evidence={p.evidence.slice(0, 1)} />
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null,
                  )}
                  <p className="text-faint">{m.taskIds.length} task(s) from this meeting are in My tasks.</p>
                </>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function MeetingsTab({ tick }: { tick: number }) {
  const [meetings, setMeetings] = useState<WorkMeeting[] | null>(null);
  useEffect(
    () =>
      void call('workday:meetings', {})
        .then(setMeetings)
        .catch(() => setMeetings([])),
    [tick],
  );
  return meetings ? <MeetingList meetings={meetings} /> : <Spinner />;
}

function SlackTab({ tick }: { tick: number }) {
  const [items, setItems] = useState<WorkItem[]>([]);
  const [messages, setMessages] = useState<WorkMessage[] | null>(null);
  useEffect(() => {
    void call('workday:items', { kinds: ['discussion', 'decision', 'blocker', 'dependency'] }).then((i) =>
      setItems(i.filter((x) => x.sourceType === 'slack')),
    );
    void call('workday:messages', { onlyMine: true }).then(setMessages);
  }, [tick]);
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Decisions, blockers and important discussions">
        <ItemList items={items} empty="Nothing extracted from Slack yet." />
      </Card>
      <Card title="Mentions and direct messages">
        {!messages ? (
          <Spinner />
        ) : messages.length === 0 ? (
          <p className="text-[0.84em] text-faint">No messages synced.</p>
        ) : (
          <ul className="space-y-2" data-testid="slack-messages">
            {messages.slice(0, 60).map((m) => (
              <li key={m.id} className="text-[0.84em]">
                <div className="flex items-center gap-2 text-[0.86em] text-faint">
                  <MessageSquare className="size-3.5" />
                  <span>{m.channelType === 'dm' ? m.channelName : `#${m.channelName}`}</span>
                  <span>· {m.userName}</span>
                  <span>· {timeAgo(m.sentAt)}</span>
                  {m.permalink && (
                    <button
                      type="button"
                      className="ml-auto text-accent hover:underline"
                      onClick={() => void call('app:openExternal', { url: m.permalink! })}
                    >
                      Open
                    </button>
                  )}
                </div>
                <p className="mt-0.5 text-fg">{m.text}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function TimelineTab({ tick }: { tick: number }) {
  const [entries, setEntries] = useState<Array<{
    at: string;
    kind: string;
    title: string;
    sub: string;
  }> | null>(null);
  useEffect(() => {
    void Promise.all([
      call('workday:tasks', {}),
      call('workday:items', {}),
      call('workday:meetings', {}),
    ]).then(([ts, items, ms]) =>
      setEntries(
        [
          ...ts.map((t) => ({
            at: t.createdAt,
            kind: t.kind,
            title: t.title,
            sub: `${t.sourceType === 'slack' ? 'Slack' : 'Meeting'}${t.assigner ? ` · from ${t.assigner}` : ''} · ${STATUS_LABEL[t.status]}`,
          })),
          ...items.map((i) => ({
            at: i.createdAt,
            kind: i.kind,
            title: i.title,
            sub: i.sourceType === 'slack' ? 'Slack' : 'Meeting',
          })),
          ...ms.map((m) => ({
            at: m.startAt,
            kind: 'meeting',
            title: m.title,
            sub: m.analysis ? 'analyzed' : 'not analyzed',
          })),
        ].sort((a, b) => b.at.localeCompare(a.at)),
      ),
    );
  }, [tick]);
  const days = useMemo(() => {
    const m = new Map<string, NonNullable<typeof entries>>();
    for (const e of entries ?? []) m.set(e.at.slice(0, 10), [...(m.get(e.at.slice(0, 10)) ?? []), e]);
    return [...m.entries()];
  }, [entries]);
  if (!entries) return <Spinner />;
  if (!entries.length)
    return (
      <EmptyState icon={<Briefcase className="size-5" />} title="Nothing yet">
        Sync to see your work timeline.
      </EmptyState>
    );
  return (
    <div className="space-y-4" data-testid="work-timeline">
      {days.map(([day, es]) => (
        <section key={day}>
          <h3 className="mb-1 text-[0.76em] font-semibold uppercase tracking-wider text-faint">
            {fmtDate(day)}
          </h3>
          <ul className="space-y-1">
            {es.map((e, i) => (
              <li key={i} className="flex items-center gap-2 text-[0.86em]">
                <span className="w-12 shrink-0 tabular-nums text-faint">{fmtTime(e.at)}</span>
                <Badge>{e.kind}</Badge>
                <span className="text-fg">{e.title}</span>
                <span className="text-faint">· {e.sub}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function AskTab() {
  const { toast } = useApp();
  const [q, setQ] = useState('');
  const [answer, setAnswer] = useState<WorkSearchAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const ask = async (question = q) => {
    if (!question.trim()) return;
    setQ(question);
    setBusy(true);
    try {
      setAnswer(await call('workday:search', { question, withAnswer: true }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="What did my manager ask me to complete?"
            className="pl-9"
            aria-label="Ask about your work"
          />
        </div>
        <Button type="submit" variant="primary" loading={busy}>
          Ask
        </Button>
      </form>
      {!answer && (
        <div className="flex flex-wrap gap-2">
          {ASK_EXAMPLES.map((x) => (
            <button
              key={x}
              type="button"
              onClick={() => void ask(x)}
              className="rounded-full border border-line px-3 py-1 text-[0.8em] text-muted hover:text-fg"
            >
              {x}
            </button>
          ))}
        </div>
      )}
      {answer && (
        <div className="space-y-3" data-testid="work-answer">
          <Card>
            {answer.insufficient ? (
              <p className="flex items-center gap-2 text-warning">
                <AlertTriangle className="size-4" /> {answer.answer}
              </p>
            ) : (
              <>
                {answer.answer && (
                  <p className="text-fg">
                    {answer.answer} <Badge tone="accent">AI, from the sources below</Badge>
                  </p>
                )}
                <p className="mt-1 text-[0.76em] text-faint">
                  {answer.interpreted.intent.replace('_', ' ')}
                  {answer.interpreted.person ? ` · ${answer.interpreted.person}` : ''}
                  {answer.interpreted.since ? ` · since ${answer.interpreted.since.slice(0, 10)}` : ''}
                  {answer.interpreted.source ? ` · ${answer.interpreted.source}` : ''}
                </p>
              </>
            )}
          </Card>
          {answer.tasks.length > 0 && (
            <TaskList tasks={answer.tasks} empty="" onChange={() => void ask(answer.question)} />
          )}
          {answer.items.length > 0 && (
            <Card title="Related decisions and blockers">
              <ItemList items={answer.items} empty="" />
            </Card>
          )}
          {answer.meetings.length > 0 && (
            <Card title="Meetings">
              <MeetingList meetings={answer.meetings} />
            </Card>
          )}
          {answer.messages.length > 0 && (
            <Card title="Slack messages">
              <ul className="space-y-1.5 text-[0.84em]">
                {answer.messages.map((m) => (
                  <li key={m.id}>
                    <span className="text-faint">
                      {m.userName} in {m.channelName}:
                    </span>{' '}
                    <span className="text-fg">{m.snippet}</span>{' '}
                    {m.permalink && (
                      <button
                        type="button"
                        className="text-accent hover:underline"
                        onClick={() => void call('app:openExternal', { url: m.permalink! })}
                      >
                        Open
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function ConnectionsTab({
  status,
  onStatus,
}: {
  status: ConnectionStatus | null;
  onStatus: (s: ConnectionStatus) => void;
}) {
  const { toast, settings, updateSettings } = useApp();
  const [token, setToken] = useState('');
  const [clientId, setClientId] = useState(settings?.workday.googleClientId ?? '');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const w = settings?.workday;
  const run = async (label: string, fn: () => Promise<ConnectionStatus>, ok?: string) => {
    setBusy(label);
    try {
      onStatus(await fn());
      if (ok) toast(ok, 'success');
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(null);
    }
  };
  if (!status || !w) return <Spinner />;
  return (
    <div className="grid gap-4 xl:grid-cols-2" data-testid="work-connections">
      <Card title="Slack" subtitle={`Read-only. Scopes: ${status.slack.scopes.join(', ')}`}>
        {status.slack.connected ? (
          <div className="space-y-2 text-[0.88em]">
            <p className="text-fg">
              Connected to <b>{status.slack.team}</b> as {status.slack.user}
            </p>
            {status.slack.error && <p className="text-danger">{status.slack.error}</p>}
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'slack-off'}
              onClick={() =>
                void run(
                  'slack-off',
                  () => call('workday:disconnectSlack'),
                  'Slack disconnected; the token was deleted',
                )
              }
            >
              Disconnect
            </Button>
          </div>
        ) : (
          <div className="space-y-2 text-[0.86em] text-muted">
            <ol className="list-decimal space-y-1 pl-5">
              <li>
                At api.slack.com/apps → <i>Create New App</i> → <i>From a manifest</i>, paste the{' '}
                <button
                  type="button"
                  className="text-accent hover:underline"
                  onClick={() =>
                    void call('workday:slackManifest')
                      .then((m) => call('app:copy', { text: m }))
                      .then(() => toast('Manifest copied', 'success'))
                  }
                >
                  FRIDAY manifest (copy)
                </button>
                .
              </li>
              <li>
                <i>Install to Workspace</i> (Slack’s own sign-in), then copy the <b>User OAuth Token</b>{' '}
                (xoxp-…).
              </li>
              <li>Paste it here. It is stored encrypted in your Keychain and never shown again.</li>
            </ol>
            <div className="flex gap-2">
              <Input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="xoxp-…"
                aria-label="Slack user token"
                autoComplete="off"
              />
              <Button
                variant="primary"
                loading={busy === 'slack'}
                disabled={!token}
                onClick={() =>
                  void run(
                    'slack',
                    () => call('workday:connectSlack', { token }).finally(() => setToken('')),
                    'Slack connected',
                  )
                }
              >
                Connect
              </Button>
            </div>
          </div>
        )}
      </Card>
      <Card title="Google Calendar & Meet" subtitle={`Read-only. Scopes: ${status.google.scopes.join(', ')}`}>
        {status.google.connected ? (
          <div className="space-y-2 text-[0.88em]">
            <p className="text-fg">Connected as {status.google.email}</p>
            {status.google.error && <p className="text-danger">{status.google.error}</p>}
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'google-off'}
              onClick={() =>
                void run(
                  'google-off',
                  () => call('workday:disconnectGoogle'),
                  'Google disconnected; tokens deleted',
                )
              }
            >
              Disconnect
            </Button>
          </div>
        ) : (
          <div className="space-y-2 text-[0.86em] text-muted">
            <p>
              Create an OAuth client of type <b>Desktop app</b> in your Google Cloud project (enable the
              Calendar and Meet REST APIs), then:
            </p>
            <Input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Client ID (…apps.googleusercontent.com)"
              aria-label="Google client ID"
            />
            <Input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={
                status.google.clientConfigured ? 'Client secret saved (enter to replace)' : 'Client secret'
              }
              aria-label="Google client secret"
              autoComplete="off"
            />
            <div className="flex gap-2">
              <Button
                loading={busy === 'client'}
                disabled={!clientId}
                onClick={() =>
                  void run(
                    'client',
                    () =>
                      call('workday:setGoogleClient', { clientId, clientSecret: secret }).finally(() =>
                        setSecret(''),
                      ),
                    'Saved',
                  )
                }
              >
                Save client
              </Button>
              <Button
                variant="primary"
                loading={busy === 'google'}
                disabled={!status.google.clientConfigured}
                onClick={() => void run('google', () => call('workday:connectGoogle'), 'Google connected')}
              >
                Sign in with Google
              </Button>
            </div>
          </div>
        )}
      </Card>
      <Card title="Sync and notifications">
        <div className="space-y-1">
          <Toggle
            label="Extract tasks automatically after each sync"
            description="Uses your selected model; nothing is sent to Slack or Google."
            checked={w.autoExtract}
            onChange={(v) => void updateSettings({ workday: { autoExtract: v } })}
          />
          <Field label="Read back (days)">
            <Input
              type="number"
              min={1}
              max={60}
              defaultValue={w.lookbackDays}
              onBlur={(e) =>
                void updateSettings({
                  workday: { lookbackDays: Math.max(1, Math.min(60, Number(e.target.value) || 7)) },
                })
              }
            />
          </Field>
          {(
            [
              ['newTasks', 'New tasks assigned to me'],
              ['deadlines', 'Approaching deadlines'],
              ['overdue', 'Overdue commitments'],
              ['unanswered', 'Messages waiting for my reply'],
              ['changes', 'Changed assignments and deadlines'],
              ['followups', 'Meeting follow-ups'],
            ] as const
          ).map(([k, label]) => (
            <Toggle
              key={k}
              label={label}
              checked={w.notify[k]}
              onChange={(v) => void updateSettings({ workday: { notify: { [k]: v } } })}
            />
          ))}
          <Toggle
            label={`Quiet hours ${w.quietHours.start}–${w.quietHours.end}`}
            description="Updates are held and sent as one digest afterwards."
            checked={w.quietHours.enabled}
            onChange={(v) => void updateSettings({ workday: { quietHours: { enabled: v } } })}
          />
        </div>
      </Card>
      <Card title="Your data">
        <p className="text-[0.86em] text-muted">
          Message text and transcripts are stored encrypted on this Mac; tasks keep short quotes as evidence.
          Every sync and change is in Activity. {ai()} never posts, replies, reacts or edits anything in Slack
          or Google.
        </p>
        <Button className="mt-3" variant="danger" size="sm" onClick={() => setConfirmDelete(true)}>
          Delete all Workday data
        </Button>
        <Modal
          open={confirmDelete}
          onClose={() => setConfirmDelete(false)}
          title="Delete all Workday data?"
          footer={
            <>
              <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmDelete(false);
                  void run('delete', () => call('workday:deleteData'), 'All Workday data deleted');
                }}
              >
                Delete
              </Button>
            </>
          }
        >
          <p className="text-[0.9em] text-muted">
            Removes synced messages, meetings, transcripts, tasks and items, and the encryption key.
            Connections stay (disconnect them separately). This can’t be undone.
          </p>
        </Modal>
      </Card>
    </div>
  );
}
