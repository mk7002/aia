import { copyText } from '../lib/clipboard';
import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Moon, RefreshCw, Sun, Sunrise } from 'lucide-react';
import type { DailyKind, DailyReport, DailySchedule, DailySettings } from '@shared/daily';
import { dateKey } from '@shared/challenges';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { ai } from '../lib/assistant';
import { timeAgo } from '../lib/format';
import { Markdown } from '../components/Markdown';
import { Badge, Button, Card, cx, EmptyState, Input, PageHeader, Spinner } from '../components/ui';

const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const LABEL: Record<DailyKind, string> = { standup: 'Standup', wrapup: 'Wrap-up' };

export function useDaily() {
  const tick = useApp((s) => s.dailyTick);
  const [data, setData] = useState<{ settings: DailySettings; reports: DailyReport[] } | null>(null);
  const reload = useCallback(
    async () =>
      setData(await call('daily:get', { limit: 60 }).catch(() => ({ settings: null as never, reports: [] }))),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload, tick]);
  return { data, reload, setData };
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const toast = useApp((s) => s.toast);
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      icon={done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      onClick={async () => {
        try {
          await copyText(text);
        } catch (e) {
          toast(`Couldn’t copy: ${errorInfo(e).message}`, 'error');
          return;
        }
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? 'Copied' : label}
    </Button>
  );
}

function ReportCard({
  kind,
  report,
  busy,
  onWrite,
  onAnswered,
}: {
  kind: DailyKind;
  report: DailyReport | null;
  busy: boolean;
  onWrite: () => void;
  onAnswered: (r: DailyReport) => void;
}) {
  const { toast } = useApp();
  const [answer, setAnswer] = useState(report?.tomorrow ?? '');
  useEffect(() => setAnswer(report?.tomorrow ?? ''), [report?.id, report?.tomorrow]);
  const Icon = kind === 'standup' ? Sun : Moon;
  const isToday = report?.day === dateKey(new Date());
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          <Icon className="size-4 text-accent" />
          {kind === 'standup' ? 'Morning standup' : 'Day wrap-up'}
          {report && !isToday && <Badge>{report.day}</Badge>}
        </span>
      }
      actions={
        <div className="flex gap-2">
          {report && <CopyButton text={report.content} />}
          <Button
            size="sm"
            variant={report ? 'ghost' : 'primary'}
            loading={busy}
            icon={<RefreshCw className="size-3.5" />}
            onClick={onWrite}
          >
            {report ? 'Rewrite' : 'Write now'}
          </Button>
        </div>
      }
    >
      <div data-testid={`daily-${kind}`}>
        {report ? (
          <>
            <div className="text-[0.92em]">
              <Markdown text={report.content} />
            </div>
            <p className="mt-3 text-[0.74em] text-faint">
              {report.ai ? `Written by ${ai()}` : `${ai()}’s summary (connect Claude for a written version)`}{' '}
              · {timeAgo(report.createdAt)} · from {report.facts.commits.length} commit
              {report.facts.commits.length === 1 ? '' : 's'}, {report.facts.tasksDone.length} task
              {report.facts.tasksDone.length === 1 ? '' : 's'}, {report.facts.shortcutRuns.length} shortcut
              run{report.facts.shortcutRuns.length === 1 ? '' : 's'}
            </p>
            {kind === 'wrapup' && (
              <form
                className="mt-4 flex items-center gap-2 rounded-xl border border-line bg-surface-2/50 p-2.5"
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    onAnswered(await call('daily:answer', { id: report.id, text: answer }));
                    toast('Saved — it’ll be first in tomorrow’s standup', 'success');
                  } catch (err) {
                    toast(errorInfo(err).message, 'error');
                  }
                }}
              >
                <Sunrise className="size-4 shrink-0 text-accent" />
                <Input
                  value={answer}
                  onChange={(e) => setAnswer(e.target.value)}
                  placeholder="What’s first tomorrow?"
                  aria-label="What’s first tomorrow?"
                  className="h-8 flex-1"
                  maxLength={300}
                />
                <Button size="sm" type="submit" disabled={answer.trim() === (report.tomorrow ?? '')}>
                  Save
                </Button>
              </form>
            )}
          </>
        ) : (
          <p className="py-6 text-center text-[0.88em] text-faint">
            {kind === 'standup'
              ? 'Written each morning from what you did since your last working day: commits, tasks, shortcuts, Claude Code sessions and challenges.'
              : 'Written each evening: what got done, what’s still open (uncommitted or unpushed work, forgotten stashes) and what to start with tomorrow.'}
          </p>
        )}
      </div>
    </Card>
  );
}

function ScheduleRow({
  kind,
  s,
  onChange,
}: {
  kind: DailyKind;
  s: DailySchedule;
  onChange: (p: Partial<DailySchedule>) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 py-2" data-testid={`schedule-${kind}`}>
      <button
        type="button"
        role="switch"
        aria-checked={s.enabled}
        aria-label={`${LABEL[kind]} automatically`}
        onClick={() => onChange({ enabled: !s.enabled })}
        className={cx(
          'relative h-5 w-9 shrink-0 rounded-full transition-colors',
          s.enabled ? 'bg-accent' : 'bg-surface-3 ring-1 ring-inset ring-line-strong',
        )}
      >
        <span
          className={cx(
            'absolute left-0 top-0.5 size-4 rounded-full bg-white shadow transition-transform',
            s.enabled ? 'translate-x-[18px]' : 'translate-x-0.5',
          )}
        />
      </button>
      <span className="w-20 text-[0.88em] text-fg">{LABEL[kind]}</span>
      <input
        type="time"
        value={s.time}
        onChange={(e) => e.target.value && onChange({ time: e.target.value })}
        aria-label={`${LABEL[kind]} time`}
        className="h-8 rounded-lg border border-line bg-surface px-2 text-[0.86em] text-fg"
        disabled={!s.enabled}
      />
      <div className="flex gap-1" role="group" aria-label={`${LABEL[kind]} days`}>
        {DAY_LETTERS.map((l, i) => {
          const d = i + 1;
          const on = s.days.includes(d);
          return (
            <button
              key={d}
              type="button"
              aria-pressed={on}
              aria-label={DAY_NAMES[i]}
              disabled={!s.enabled || (on && s.days.length === 1)}
              onClick={() => onChange({ days: on ? s.days.filter((x) => x !== d) : [...s.days, d] })}
              className={cx(
                'size-7 rounded-full text-[0.78em] font-medium disabled:opacity-50',
                on ? 'bg-accent text-accent-contrast' : 'bg-surface-3 text-muted',
              )}
            >
              {l}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function DailyScreen({ reportId }: { reportId?: string }) {
  const { toast } = useApp();
  const { data, reload, setData } = useDaily();
  const [busy, setBusy] = useState<DailyKind | null>(null);
  const [viewing, setViewing] = useState<string | null>(reportId ?? null);
  useEffect(() => setViewing(reportId ?? null), [reportId]);

  if (!data)
    return (
      <div className="grid h-full place-items-center">
        <Spinner />
      </div>
    );
  const latest = (k: DailyKind) => data.reports.find((r) => r.kind === k) ?? null;
  const shown = viewing ? data.reports.find((r) => r.id === viewing) : null;
  const write = async (kind: DailyKind) => {
    setBusy(kind);
    try {
      await call('daily:generate', { kind });
      await reload();
      setViewing(null);
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const updateSchedule = async (kind: DailyKind, p: Partial<DailySchedule>) => {
    try {
      const settings = await call('daily:settings', { [kind]: p });
      setData({ ...data, settings });
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };
  const answered = (r: DailyReport) =>
    setData({ ...data, reports: data.reports.map((x) => (x.id === r.id ? r : x)) });

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        title="Daily"
        subtitle={`A standup each morning and a wrap-up each evening — ${ai()} writes them from what you actually did.`}
      />
      <div className="mx-auto grid max-w-[1400px] grid-cols-[1fr_300px] gap-4 px-8 pb-10">
        <div className="min-w-0 space-y-4">
          {shown ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => setViewing(null)}>
                ← Back to today
              </Button>
              <ReportCard
                kind={shown.kind}
                report={shown}
                busy={busy === shown.kind}
                onWrite={() => void write(shown.kind)}
                onAnswered={answered}
              />
            </>
          ) : (
            <>
              <ReportCard
                kind="standup"
                report={latest('standup')}
                busy={busy === 'standup'}
                onWrite={() => void write('standup')}
                onAnswered={answered}
              />
              <ReportCard
                kind="wrapup"
                report={latest('wrapup')}
                busy={busy === 'wrapup'}
                onWrite={() => void write('wrapup')}
                onAnswered={answered}
              />
            </>
          )}
        </div>
        <div className="space-y-4">
          <Card title="Automatically">
            {data.settings && (
              <>
                <ScheduleRow
                  kind="standup"
                  s={data.settings.standup}
                  onChange={(p) => void updateSchedule('standup', p)}
                />
                <ScheduleRow
                  kind="wrapup"
                  s={data.settings.wrapup}
                  onChange={(p) => void updateSchedule('wrapup', p)}
                />
              </>
            )}
            <p className="mt-2 text-[0.76em] text-faint">
              You get a notification when it’s ready. Uses registered projects (Projects screen) for git
              activity. Wrap-ups are also noted in your daily note.
            </p>
          </Card>
          <Card title="History">
            {data.reports.length === 0 ? (
              <EmptyState title="Nothing yet">
                Your first one appears at the next scheduled time, or press Write now.
              </EmptyState>
            ) : (
              <ul className="space-y-0.5" aria-label="Past reports">
                {data.reports.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => setViewing(r.id)}
                      className={cx(
                        'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[0.84em] hover:bg-surface-3',
                        viewing === r.id && 'bg-surface-3',
                      )}
                    >
                      {r.kind === 'standup' ? (
                        <Sun className="size-3.5 text-faint" />
                      ) : (
                        <Moon className="size-3.5 text-faint" />
                      )}
                      <span className="flex-1 text-fg">{LABEL[r.kind]}</span>
                      <span className="tabular-nums text-faint">{r.day}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

/** Dashboard: today's standup at a glance. */
export function DailyDashboardCard() {
  const { navigate } = useApp();
  const { data } = useDaily();
  const today = dateKey(new Date());
  const r = data?.reports.find((x) => x.day === today);
  if (!r) return null;
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          {r.kind === 'standup' ? (
            <Sun className="size-4 text-accent" />
          ) : (
            <Moon className="size-4 text-accent" />
          )}
          {r.kind === 'standup' ? 'Today’s standup' : 'Today’s wrap-up'}
        </span>
      }
      actions={
        <div className="flex gap-2">
          <CopyButton text={r.content} />
          <Button size="sm" variant="ghost" onClick={() => navigate({ name: 'daily', reportId: r.id })}>
            Open
          </Button>
        </div>
      }
    >
      <div className="line-clamp-[10] text-[0.88em]" data-testid="daily-dashboard">
        <Markdown text={r.content} />
      </div>
    </Card>
  );
}
