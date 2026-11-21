import { useCallback, useEffect, useMemo, useState } from 'react';
import { ai } from '../lib/assistant';
import {
  Archive,
  ArchiveRestore,
  Bell,
  Check,
  ChevronDown,
  Copy,
  Flame,
  MessageCircleHeart,
  Minus,
  Pencil,
  Plus,
  SkipForward,
  Sparkles,
  Trash2,
  Trophy,
  X,
} from 'lucide-react';
import {
  addDays,
  CHALLENGE_COLORS,
  CHALLENGE_EMOJIS,
  CHALLENGE_TEMPLATES,
  dailyCompletion,
  dateKey,
  durationLabel,
  endDate,
  formatValue,
  isoWeekday,
  isScheduledOn,
  newChallengeDraft,
  scheduleLabel,
  stateOn,
  stats,
  successRateLast,
  targetLabel,
  valueProgress,
  DURATION_PRESETS,
  type Challenge,
  type ChallengeDraft,
  type DayState,
} from '@shared/challenges';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { AreaChart, RingMeter } from '../components/charts';
import {
  Badge,
  Button,
  cx,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  PageHeader,
  Segmented,
  Select,
  Spinner,
  Textarea,
} from '../components/ui';

// ---------------------------------------------------------------- data

export function useChallenges(includeArchived = false) {
  const tick = useApp((s) => s.challengeTick);
  const [list, setList] = useState<Challenge[] | null>(null);
  const reload = useCallback(
    async () => setList(await call('challenges:list', { includeArchived }).catch(() => [])),
    [includeArchived],
  );
  useEffect(() => {
    void reload();
  }, [reload, tick]);
  // Re-evaluate "today" after midnight.
  const [today, setToday] = useState(() => dateKey(new Date()));
  useEffect(() => {
    const t = setInterval(() => setToday(dateKey(new Date())), 60_000);
    return () => clearInterval(t);
  }, []);
  return { list, reload, today };
}

const STATE_STYLE: Record<DayState, { bg: string; label: string }> = {
  done: { bg: 'bg-success', label: 'Done' },
  partial: { bg: 'bg-warning', label: 'Partial' },
  failed: { bg: 'bg-danger', label: 'Missed' },
  missed: { bg: 'bg-danger/70', label: 'Missed' },
  skipped: { bg: 'bg-info/70', label: 'Rest / skipped' },
  pending: { bg: 'bg-surface-3 ring-1 ring-inset ring-accent/60', label: 'Today' },
  upcoming: { bg: 'bg-surface-3', label: 'Upcoming' },
  off: { bg: 'bg-transparent', label: 'Not scheduled' },
};

const niceDay = (key: string, today: string) =>
  key === today
    ? 'Today'
    : key === addDays(today, -1)
      ? 'Yesterday'
      : new Date(`${key}T12:00:00`).toLocaleDateString(undefined, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        });

/** Step for +/- buttons: 1 for small targets, else ~10% of the target. */
const stepFor = (c: Challenge) =>
  c.target <= 20 ? 1 : Math.max(1, Math.round(c.target / 10 / 5) * 5 || Math.round(c.target / 10));

// ---------------------------------------------------------------- check-in controls

export function CheckInControls({ c, day, compact }: { c: Challenge; day: string; compact?: boolean }) {
  const { toast } = useApp();
  const e = c.entries[day];
  const [typed, setTyped] = useState<string>('');
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      toast(errorInfo(err).message, 'error');
    }
  };
  if (c.type === 'measurable') {
    const value = e?.value ?? 0;
    const pct = valueProgress(c, value);
    return (
      <div className={cx('flex items-center gap-2', compact ? 'w-56' : 'w-72')}>
        <div className="min-w-0 flex-1">
          <div className="flex justify-between text-[0.76em] tabular-nums">
            <span className="text-fg">{formatValue(value, '')}</span>
            <span className="text-faint">{targetLabel(c)}</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-3">
            <div
              className="h-full rounded-full transition-[width] duration-500"
              style={{ width: `${pct * 100}%`, background: c.color }}
            />
          </div>
        </div>
        <IconButton
          label={`Decrease ${c.title}`}
          className="size-7"
          onClick={() => void act(() => call('challenges:addValue', { id: c.id, day, amount: -stepFor(c) }))}
        >
          <Minus className="size-3.5" />
        </IconButton>
        {!compact && (
          <form
            onSubmit={(ev) => {
              ev.preventDefault();
              const n = Number(typed);
              if (typed.trim() === '' || !Number.isFinite(n)) return;
              void act(() => call('challenges:checkIn', { id: c.id, day, status: 'done', value: n })).then(
                () => setTyped(''),
              );
            }}
          >
            <input
              value={typed}
              onChange={(ev) => setTyped(ev.target.value)}
              inputMode="decimal"
              placeholder="set"
              aria-label={`Set ${c.title} value`}
              className="h-7 w-12 rounded-md border border-line bg-surface-2 px-1.5 text-center text-[0.8em] text-fg focus:border-accent focus:outline-none"
            />
          </form>
        )}
        <button
          type="button"
          aria-label={`Add to ${c.title}`}
          onClick={() => void act(() => call('challenges:addValue', { id: c.id, day, amount: stepFor(c) }))}
          className="grid size-7 place-items-center rounded-lg text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.25)]"
          style={{ background: c.color }}
        >
          <Plus className="size-4" />
        </button>
      </div>
    );
  }
  const status = e?.status;
  const btn = (s: 'done' | 'failed' | 'skipped', label: string, icon: React.ReactNode, on: string) => (
    <button
      type="button"
      aria-label={`${label}: ${c.title}`}
      aria-pressed={status === s}
      title={label}
      onClick={() =>
        void act(() => call('challenges:checkIn', { id: c.id, day, status: status === s ? null : s }))
      }
      className={cx(
        'grid size-8 place-items-center rounded-full border transition-all active:scale-90',
        status === s ? on : 'border-line text-faint hover:border-line-strong hover:text-fg',
      )}
    >
      {icon}
    </button>
  );
  return (
    <div className="flex items-center gap-1.5">
      {!compact &&
        btn(
          'skipped',
          'Skip (rest day)',
          <SkipForward className="size-3.5" />,
          'border-info/50 bg-info/15 text-info',
        )}
      {btn('failed', 'Missed', <X className="size-4" />, 'border-danger/50 bg-danger/15 text-danger')}
      <button
        type="button"
        aria-label={`Done: ${c.title}`}
        aria-pressed={status === 'done'}
        title="Done"
        onClick={() =>
          void act(() =>
            call('challenges:checkIn', { id: c.id, day, status: status === 'done' ? null : 'done' }),
          )
        }
        className={cx(
          'grid size-9 place-items-center rounded-full border-2 transition-all active:scale-90',
          status === 'done' ? 'border-transparent text-white' : 'border-line-strong text-faint hover:text-fg',
        )}
        style={status === 'done' ? { background: c.color, boxShadow: `0 0 18px -4px ${c.color}` } : undefined}
      >
        <Check className="size-4" strokeWidth={3} />
      </button>
    </div>
  );
}

function ChallengeRow({
  c,
  day,
  today,
  onOpen,
}: {
  c: Challenge;
  day: string;
  today: string;
  onOpen: () => void;
}) {
  const s = stats(c, today);
  const st = stateOn(c, day, today);
  return (
    <li
      className={cx(
        'panel panel-hover flex items-center gap-3 rounded-2xl p-3 pr-4',
        st === 'done' && 'opacity-80',
      )}
      data-testid={`challenge-row-${c.title}`}
    >
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span
          className="grid size-11 shrink-0 place-items-center rounded-xl text-[1.4em]"
          style={{ background: `${c.color}22`, boxShadow: `inset 0 0 0 1px ${c.color}44` }}
        >
          {c.emoji}
        </span>
        <span className="min-w-0">
          <span
            className={cx(
              'block truncate font-medium text-fg',
              st === 'done' && 'line-through decoration-faint',
            )}
          >
            {c.title}
          </span>
          <span className="flex items-center gap-2 text-[0.76em] text-muted">
            {c.durationDays
              ? `Day ${Math.min(s.dayNumber, c.durationDays)}/${c.durationDays}`
              : `Day ${s.dayNumber}`}
            {s.currentStreak > 0 && (
              <span className="inline-flex items-center gap-0.5 text-warning">
                <Flame className="size-3" />
                {s.currentStreak}
              </span>
            )}
            {c.entries[day]?.note && <span className="truncate text-faint">· {c.entries[day]!.note}</span>}
          </span>
        </span>
      </button>
      <CheckInControls c={c} day={day} />
    </li>
  );
}

// ---------------------------------------------------------------- calendar

function Calendar({
  c,
  today,
  selected,
  onSelect,
}: {
  c: Challenge;
  today: string;
  selected: string | null;
  onSelect: (d: string) => void;
}) {
  const end = endDate(c);
  // Show from the start (or ~6 months back for long/forever challenges) to the end (or ~1 month ahead).
  const from = c.startDate < addDays(today, -182) ? addDays(today, -182) : c.startDate;
  const to =
    end && end < addDays(today, 31) ? end : addDays(today, 31) < (end ?? '9999') ? addDays(today, 31) : end!;
  const months: Array<{ label: string; days: string[] }> = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const label = new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (!months.length || months.at(-1)!.label !== label) months.push({ label, days: [] });
    months.at(-1)!.days.push(d);
  }
  return (
    <div className="space-y-4" data-testid="challenge-calendar">
      {months.map((m) => (
        <div key={m.label}>
          <div className="mb-1.5 text-[0.74em] font-medium text-muted">{m.label}</div>
          <div className="grid max-w-[288px] grid-cols-7 gap-1">
            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((l, i) => (
              <span key={i} className="text-center text-[0.62em] text-faint">
                {l}
              </span>
            ))}
            {Array.from({ length: isoWeekday(m.days[0]!) - 1 }).map((_, i) => (
              <span key={`pad${i}`} />
            ))}
            {m.days.map((d) => {
              const st = stateOn(c, d, today);
              const clickable = d <= today && d >= c.startDate;
              return (
                <button
                  key={d}
                  type="button"
                  disabled={!clickable}
                  onClick={() => onSelect(d)}
                  title={`${niceDay(d, today)}: ${STATE_STYLE[st].label}${c.entries[d]?.value != null ? ` · ${formatValue(c.entries[d]!.value!, c.unit)}` : ''}`}
                  aria-label={`${d} ${STATE_STYLE[st].label}`}
                  className={cx(
                    'grid aspect-square place-items-center rounded-md text-[0.66em] tabular-nums transition-transform',
                    STATE_STYLE[st].bg,
                    st === 'done' || st === 'failed' || st === 'partial'
                      ? 'text-white'
                      : st === 'off'
                        ? 'text-faint/50'
                        : 'text-muted',
                    clickable && 'hover:scale-110',
                    selected === d && 'ring-2 ring-fg',
                  )}
                >
                  {Number(d.slice(8))}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      <div className="flex flex-wrap gap-3 text-[0.72em] text-muted">
        {(['done', 'partial', 'failed', 'skipped'] as DayState[]).map((s) => (
          <span key={s} className="flex items-center gap-1.5">
            <span className={cx('size-2.5 rounded-sm', STATE_STYLE[s].bg)} />
            {STATE_STYLE[s].label}
          </span>
        ))}
      </div>
    </div>
  );
}

function DayEditor({ c, day, today }: { c: Challenge; day: string; today: string }) {
  const { toast } = useApp();
  const [note, setNote] = useState(c.entries[day]?.note ?? '');
  useEffect(() => setNote(c.entries[day]?.note ?? ''), [c, day]);
  return (
    <div className="rounded-xl border border-line bg-surface-2/60 p-3" data-testid="day-editor">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[0.84em] font-medium text-fg">{niceDay(day, today)}</span>
        <CheckInControls c={c} day={day} compact={false} />
      </div>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await call('challenges:checkIn', {
              id: c.id,
              day,
              status: c.entries[day]?.status ?? 'done',
              value: c.entries[day]?.value ?? undefined,
              note,
            });
            toast('Note saved', 'success');
          } catch (err) {
            toast(errorInfo(err).message, 'error');
          }
        }}
      >
        <Input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="How did it go? (note)"
          aria-label="Day note"
          className="h-8 text-[0.84em]"
        />
        <Button size="sm" type="submit">
          Save
        </Button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------------- detail

function Detail({
  c,
  today,
  onClose,
  onEdit,
}: {
  c: Challenge;
  today: string;
  onClose: () => void;
  onEdit: () => void;
}) {
  const { toast, navigate, loadMessages } = useApp();
  const s = stats(c, today);
  const [day, setDay] = useState<string | null>(isScheduledOn(c, today) || c.entries[today] ? today : null);
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };
  const notes = Object.entries(c.entries)
    .filter(([, e]) => e.note)
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 6);
  return (
    <aside
      className="panel anim-rise flex w-[400px] shrink-0 flex-col overflow-hidden rounded-2xl"
      aria-label="Challenge details"
    >
      <div className="flex items-start gap-3 border-b border-line p-4">
        <span
          className="grid size-12 shrink-0 place-items-center rounded-2xl text-[1.6em]"
          style={{ background: `${c.color}22`, boxShadow: `inset 0 0 0 1px ${c.color}55` }}
        >
          {c.emoji}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[1.05em] font-semibold text-fg">{c.title}</div>
          <div className="text-[0.78em] text-muted">
            {targetLabel(c)} · {scheduleLabel(c)} · {durationLabel(c)}
          </div>
          {c.reminders.some((r) => r.enabled) && (
            <div className="mt-0.5 flex items-center gap-1 text-[0.74em] text-faint">
              <Bell className="size-3" />
              {c.reminders
                .filter((r) => r.enabled)
                .map((r) => r.time)
                .join(', ')}
            </div>
          )}
        </div>
        <IconButton label="Close details" onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <div className="grid grid-cols-4 gap-2 text-center">
          {[
            ['Streak', `🔥 ${s.currentStreak}`],
            ['Best', String(s.bestStreak)],
            ['Success', `${Math.round(s.successRate * 100)}%`],
            ['Left', s.daysLeft < 0 ? '∞' : String(s.daysLeft)],
          ].map(([l, v]) => (
            <div key={l} className="rounded-xl border border-line bg-surface-2/50 py-2">
              <div className="text-[1.05em] font-semibold tabular-nums text-fg">{v}</div>
              <div className="text-[0.68em] text-faint">{l}</div>
            </div>
          ))}
        </div>
        {c.durationDays && (
          <div>
            <div className="mb-1 flex justify-between text-[0.74em] text-muted">
              <span>{Math.round(s.completionProgress * 100)}% complete</span>
              <span>
                {s.isFinished
                  ? 'Finished'
                  : s.isUpcoming
                    ? `Starts ${c.startDate}`
                    : `Day ${s.dayNumber} of ${c.durationDays}`}
              </span>
            </div>
            <div className="relative h-2 overflow-hidden rounded-full bg-surface-3">
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-fg/15"
                style={{ width: `${s.timeProgress * 100}%` }}
              />
              <div
                className="absolute inset-y-0 left-0 rounded-full"
                style={{ width: `${s.completionProgress * 100}%`, background: c.color }}
              />
            </div>
          </div>
        )}
        {day && <DayEditor c={c} day={day} today={today} />}
        <Calendar c={c} today={today} selected={day} onSelect={setDay} />
        {notes.length > 0 && (
          <div>
            <div className="mb-1.5 text-[0.72em] font-semibold uppercase tracking-[0.12em] text-faint">
              Notes
            </div>
            <ul className="space-y-1 text-[0.8em]">
              {notes.map(([d, e]) => (
                <li key={d} className="flex gap-2">
                  <span className="shrink-0 text-faint">{niceDay(d, today)}</span>
                  <span className="text-muted">{e.note}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {c.notes && <p className="rounded-xl bg-surface-2/50 p-3 text-[0.8em] text-muted">{c.notes}</p>}
      </div>
      <div className="flex flex-wrap gap-2 border-t border-line p-3">
        <Button
          size="sm"
          variant="primary"
          icon={<MessageCircleHeart className="size-3.5" />}
          onClick={() =>
            void act(async () => {
              const { conversationId } = await call('challenges:coach', { id: c.id });
              navigate({ name: 'chat', conversationId });
              void loadMessages(conversationId);
            })
          }
        >
          Ask coach
        </Button>
        <Button size="sm" icon={<Pencil className="size-3.5" />} onClick={onEdit}>
          Edit
        </Button>
        <IconButton
          label="Duplicate"
          onClick={() =>
            void act(() =>
              call('challenges:duplicate', { id: c.id }).then(() =>
                toast('Duplicated — starts today', 'success'),
              ),
            )
          }
        >
          <Copy className="size-4" />
        </IconButton>
        <IconButton
          label={c.archived ? 'Unarchive' : 'Archive'}
          onClick={() => void act(() => call('challenges:archive', { id: c.id, archived: !c.archived }))}
        >
          {c.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
        </IconButton>
        <IconButton
          label="Delete challenge"
          onClick={() => {
            if (window.confirm(`Delete “${c.title}” and all of its history? This can’t be undone.`))
              void act(() => call('challenges:delete', { id: c.id }).then(onClose));
          }}
        >
          <Trash2 className="size-4" />
        </IconButton>
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- editor

const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function Chip({
  on,
  onClick,
  children,
  label,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      onClick={onClick}
      className={cx(
        'rounded-full border px-3 py-1 text-[0.8em] transition-colors',
        on ? 'border-accent/60 bg-accent/15 text-fg' : 'border-line text-muted hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}

export function ChallengeEditor({
  initial,
  id,
  onClose,
  onSaved,
}: {
  initial: ChallengeDraft;
  id?: string;
  onClose: () => void;
  onSaved: (c: Challenge) => void;
}) {
  const [d, setD] = useState<ChallengeDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [customDays, setCustomDays] = useState(
    !DURATION_PRESETS.includes(initial.durationDays ?? -1) && initial.durationDays != null,
  );
  const set = (p: Partial<ChallengeDraft>) => setD({ ...d, ...p });
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      onSaved(await call('challenges:save', { id, challenge: d }));
    } catch (e) {
      setError(errorInfo(e).message);
    } finally {
      setSaving(false);
    }
  };
  const H = ({ children }: { children: React.ReactNode }) => (
    <h3 className="mb-2 text-[0.72em] font-semibold uppercase tracking-[0.12em] text-faint">{children}</h3>
  );
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={id ? `Edit “${initial.title}”` : 'New challenge'}
      footer={
        <>
          {error && (
            <p className="mr-auto self-center text-[0.84em] text-danger" role="alert">
              {error}
            </p>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            {id ? 'Save changes' : 'Start challenge'}
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <div className="flex items-center gap-3">
          <span
            className="grid size-14 shrink-0 place-items-center rounded-2xl text-[1.8em]"
            style={{ background: `${d.color}22`, boxShadow: `inset 0 0 0 1px ${d.color}55` }}
          >
            {d.emoji}
          </span>
          <Input
            value={d.title}
            onChange={(e) => set({ title: e.target.value })}
            placeholder="e.g. Read every day"
            aria-label="Challenge name"
            className="h-11 text-[1.05em] font-medium"
            autoFocus
          />
        </div>
        <section>
          <H>Icon &amp; colour</H>
          <div className="flex flex-wrap gap-1">
            {CHALLENGE_EMOJIS.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => set({ emoji: e })}
                aria-label={`Emoji ${e}`}
                className={cx(
                  'grid size-9 place-items-center rounded-lg text-[1.2em] hover:bg-surface-3',
                  d.emoji === e && 'bg-surface-3 ring-1 ring-accent',
                )}
              >
                {e}
              </button>
            ))}
          </div>
          <div className="mt-2 flex gap-1.5">
            {CHALLENGE_COLORS.map((col) => (
              <button
                key={col}
                type="button"
                onClick={() => set({ color: col })}
                aria-label={`Colour ${col}`}
                className={cx(
                  'size-6 rounded-full ring-offset-2 ring-offset-elevated',
                  d.color === col && 'ring-2 ring-fg',
                )}
                style={{ background: col }}
              />
            ))}
          </div>
        </section>
        <section>
          <H>How do you track it?</H>
          <Segmented
            label="Tracking"
            value={d.type}
            onChange={(type) => set({ type, target: type === 'check' ? 1 : d.target > 1 ? d.target : 10 })}
            options={[
              { value: 'check', label: 'Yes / No' },
              { value: 'measurable', label: 'A number' },
            ]}
          />
          {d.type === 'check' ? (
            <p className="mt-2 text-[0.82em] text-faint">Each day you mark it as done ✅ or missed ❌.</p>
          ) : (
            <div className="mt-3 grid grid-cols-[140px_120px_1fr] gap-2">
              <Select
                value={d.goalKind}
                onChange={(e) => set({ goalKind: e.target.value as ChallengeDraft['goalKind'] })}
                aria-label="Goal kind"
              >
                <option value="atLeast">At least</option>
                <option value="atMost">At most</option>
              </Select>
              <Input
                type="number"
                min={0}
                value={d.target}
                onChange={(e) => set({ target: Number(e.target.value) })}
                aria-label="Target"
              />
              <Input
                value={d.unit}
                onChange={(e) => set({ unit: e.target.value })}
                placeholder="steps, pages, glasses, min…"
                aria-label="Unit"
              />
            </div>
          )}
        </section>
        <section>
          <H>How long?</H>
          <div className="flex flex-wrap gap-1.5">
            {DURATION_PRESETS.map((n) => (
              <Chip
                key={n}
                on={d.durationDays === n && !customDays}
                onClick={() => (setCustomDays(false), set({ durationDays: n }))}
              >
                {n} days
              </Chip>
            ))}
            <Chip on={customDays} onClick={() => setCustomDays(true)}>
              Custom
            </Chip>
            <Chip
              on={d.durationDays === null}
              onClick={() => (setCustomDays(false), set({ durationDays: null }))}
            >
              ∞ Forever
            </Chip>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3">
            {customDays && (
              <Field label="Days">
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  value={d.durationDays ?? 30}
                  onChange={(e) => set({ durationDays: Math.max(1, Number(e.target.value) || 1) })}
                  aria-label="Custom days"
                />
              </Field>
            )}
            <Field label="Starts">
              <Input
                type="date"
                value={d.startDate}
                onChange={(e) => e.target.value && set({ startDate: e.target.value })}
                aria-label="Start date"
              />
            </Field>
          </div>
          {d.durationDays && (
            <p className="mt-1 text-[0.78em] text-faint">
              Ends {new Date(`${endDate(d)}T12:00:00`).toLocaleDateString(undefined, { dateStyle: 'medium' })}
            </p>
          )}
        </section>
        <section>
          <H>Which days?</H>
          <Segmented
            label="Schedule"
            value={d.scheduleType}
            onChange={(scheduleType) => set({ scheduleType })}
            options={[
              { value: 'daily', label: 'Every day' },
              { value: 'weekdays', label: 'Days of week' },
              { value: 'interval', label: 'Every N days' },
            ]}
          />
          {d.scheduleType === 'weekdays' && (
            <div className="mt-3 space-y-2">
              <div className="flex gap-1.5">
                {WEEKDAY_NAMES.map((n, i) => (
                  <Chip
                    key={n}
                    on={d.weekdays.includes(i + 1)}
                    onClick={() =>
                      set({
                        weekdays: d.weekdays.includes(i + 1)
                          ? d.weekdays.filter((w) => w !== i + 1)
                          : [...d.weekdays, i + 1].sort(),
                      })
                    }
                  >
                    {n}
                  </Chip>
                ))}
              </div>
              <div className="flex gap-1.5 text-[0.9em]">
                <Button size="sm" variant="ghost" onClick={() => set({ weekdays: [1, 2, 3, 4, 5] })}>
                  Mon–Fri
                </Button>
                <Button size="sm" variant="ghost" onClick={() => set({ weekdays: [6, 7] })}>
                  Weekends
                </Button>
                <Button size="sm" variant="ghost" onClick={() => set({ weekdays: [1, 3, 5] })}>
                  Mon/Wed/Fri
                </Button>
              </div>
            </div>
          )}
          {d.scheduleType === 'interval' && (
            <div className="mt-3 flex items-center gap-2 text-[0.9em] text-muted">
              Every
              <Input
                type="number"
                min={1}
                max={365}
                value={d.intervalDays}
                onChange={(e) => set({ intervalDays: Math.max(1, Number(e.target.value) || 1) })}
                className="w-20"
                aria-label="Interval days"
              />
              days
            </div>
          )}
        </section>
        <section>
          <div className="mb-2 flex items-center justify-between">
            <H>Reminders</H>
            <Button
              size="sm"
              variant="ghost"
              icon={<Plus className="size-3.5" />}
              onClick={() => set({ reminders: [...d.reminders, { time: '09:00', enabled: true }] })}
              disabled={d.reminders.length >= 6}
            >
              Add time
            </Button>
          </div>
          {d.reminders.length === 0 ? (
            <p className="text-[0.82em] text-faint">No reminders — you won’t be notified.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {d.reminders.map((r, i) => (
                <span
                  key={i}
                  className="flex items-center gap-1 rounded-xl border border-line bg-surface-2/60 py-1 pl-2 pr-1"
                >
                  <Bell className="size-3.5 text-accent" />
                  <input
                    type="time"
                    value={r.time}
                    onChange={(e) =>
                      set({
                        reminders: d.reminders.map((x, k) => (k === i ? { ...x, time: e.target.value } : x)),
                      })
                    }
                    aria-label={`Reminder ${i + 1}`}
                    className="bg-transparent text-[0.86em] text-fg focus:outline-none"
                  />
                  <IconButton
                    label="Remove reminder"
                    className="size-6"
                    onClick={() => set({ reminders: d.reminders.filter((_, k) => k !== i) })}
                  >
                    <X className="size-3.5" />
                  </IconButton>
                </span>
              ))}
            </div>
          )}
          {d.reminders.length > 0 && (
            <Input
              className="mt-2"
              value={d.reminderMessage}
              onChange={(e) => set({ reminderMessage: e.target.value })}
              placeholder="Reminder message (optional) — e.g. Shoes on! 👟"
              aria-label="Reminder message"
            />
          )}
        </section>
        <section>
          <H>Why it matters (optional)</H>
          <Textarea
            rows={2}
            value={d.notes}
            onChange={(e) => set({ notes: e.target.value })}
            placeholder={`Your reason — ${ai()}’s coach uses it to keep you motivated.`}
            aria-label="Notes"
          />
        </section>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- planner

function Planner({ onClose, onEdit }: { onClose: () => void; onEdit: (d: ChallengeDraft) => void }) {
  const { toast } = useApp();
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<ChallengeDraft[] | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const add = async () => {
    setBusy(true);
    try {
      for (const i of picked) await call('challenges:save', { challenge: drafts![i]! });
      toast(`Started ${picked.length} challenge${picked.length === 1 ? '' : 's'}`, 'success');
      onClose();
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={`Plan with ${ai()}`}
      footer={
        drafts ? (
          <>
            <Button variant="ghost" onClick={() => (setDrafts(null), setPicked([]))}>
              Back
            </Button>
            <Button variant="primary" loading={busy} disabled={!picked.length} onClick={() => void add()}>
              Start {picked.length || ''} selected
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              icon={<Sparkles className="size-4" />}
              disabled={goal.trim().length < 3}
              onClick={async () => {
                setBusy(true);
                try {
                  const out = await call('challenges:plan', { goal });
                  setDrafts(out);
                  setPicked(out.map((_, i) => i));
                } catch (e) {
                  toast(errorInfo(e).message, 'error');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Suggest challenges
            </Button>
          </>
        )
      }
    >
      {!drafts ? (
        <>
          <Textarea
            rows={3}
            autoFocus
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="What do you want to achieve? e.g. Run a 10k by March · Sleep better · Learn Spanish basics · Spend less on food"
            aria-label="Your goal"
          />
          <p className="mt-2 text-[0.8em] text-faint">
            {ai()} suggests small daily challenges with realistic targets and reminder times. You choose which
            to start and can edit each one.
          </p>
        </>
      ) : (
        <ul className="space-y-2">
          {drafts.map((d, i) => {
            const on = picked.includes(i);
            return (
              <li
                key={i}
                className={cx(
                  'flex items-start gap-3 rounded-2xl border p-3 transition-colors',
                  on ? 'border-accent/50 bg-accent/[0.05]' : 'border-line',
                )}
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => setPicked(on ? picked.filter((x) => x !== i) : [...picked, i])}
                  aria-label={`Select ${d.title}`}
                  className="mt-1.5"
                />
                <span className="text-[1.5em]">{d.emoji}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-fg">{d.title}</div>
                  <div className="text-[0.8em] text-muted">
                    {targetLabel(d)} · {scheduleLabel(d)} · {durationLabel(d)}
                    {d.reminders.length ? ` · ⏰ ${d.reminders.map((r) => r.time).join(', ')}` : ''}
                  </div>
                  {d.notes && <div className="mt-1 text-[0.78em] text-faint">{d.notes}</div>}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Pencil className="size-3.5" />}
                  onClick={() => onEdit(d)}
                >
                  Edit
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- screen

function NewMenu({
  today,
  onPick,
  onPlan,
}: {
  today: string;
  onPick: (d: ChallengeDraft) => void;
  onPlan: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative flex gap-2">
      <Button size="sm" icon={<Sparkles className="size-3.5" />} onClick={onPlan}>
        Plan with {ai()}
      </Button>
      <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setOpen(!open)}>
        New challenge <ChevronDown className="size-3.5" />
      </Button>
      {open && (
        <div
          className="absolute right-0 top-full z-40 mt-2 max-h-[70vh] w-72 overflow-y-auto rounded-2xl border border-line-strong bg-elevated p-1.5 shadow-panel"
          role="menu"
          aria-label="New challenge"
          onMouseLeave={() => setOpen(false)}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => (setOpen(false), onPick(newChallengeDraft(today)))}
            className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[0.88em] hover:bg-surface-3"
          >
            <Plus className="size-4 text-accent" /> Blank challenge
          </button>
          <div className="my-1 h-px bg-line" />
          <div className="px-2.5 pb-1 pt-1 text-[0.68em] font-semibold uppercase tracking-[0.12em] text-faint">
            Templates
          </div>
          {CHALLENGE_TEMPLATES.map((t) => (
            <button
              key={t.title}
              type="button"
              role="menuitem"
              onClick={() => (setOpen(false), onPick(newChallengeDraft(today, t)))}
              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left hover:bg-surface-3"
            >
              <span className="text-[1.15em]">{t.emoji}</span>
              <span className="min-w-0">
                <span className="block text-[0.86em] text-fg">{t.title}</span>
                <span className="block text-[0.72em] text-faint">
                  {targetLabel(newChallengeDraft(today, t))}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function WeekStrip({
  list,
  today,
  day,
  onPick,
}: {
  list: Challenge[];
  today: string;
  day: string;
  onPick: (d: string) => void;
}) {
  const days = dailyCompletion(list, 7, today);
  return (
    <div className="flex gap-1.5" role="group" aria-label="Pick a day">
      {days.map((x) => {
        const on = x.day === day;
        return (
          <button
            key={x.day}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(x.day)}
            className={cx(
              'flex w-11 flex-col items-center gap-1 rounded-xl border py-1.5 transition-colors',
              on ? 'border-accent/60 bg-accent/10' : 'border-transparent hover:bg-surface-3/60',
            )}
          >
            <span className="text-[0.66em] uppercase text-faint">
              {new Date(`${x.day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' })}
            </span>
            <span
              className={cx(
                'text-[0.9em] font-semibold tabular-nums',
                x.day === today ? 'text-accent' : 'text-fg',
              )}
            >
              {Number(x.day.slice(8))}
            </span>
            <span
              className={cx(
                'size-1.5 rounded-full',
                x.rate === null
                  ? 'bg-transparent'
                  : x.rate >= 1
                    ? 'bg-success'
                    : x.rate > 0
                      ? 'bg-warning'
                      : x.day === today
                        ? 'bg-surface-3'
                        : 'bg-danger/70',
              )}
            />
          </button>
        );
      })}
    </div>
  );
}

export function ChallengesScreen({ challengeId }: { challengeId?: string }) {
  const [tab, setTab] = useState<'today' | 'all' | 'insights'>('today');
  const [showArchived, setShowArchived] = useState(false);
  const { list, today } = useChallenges(true);
  const [day, setDay] = useState(today);
  const [selected, setSelected] = useState<string | null>(challengeId ?? null);
  const [editing, setEditing] = useState<{ draft: ChallengeDraft; id?: string } | null>(null);
  const [planning, setPlanning] = useState(false);
  useEffect(() => setSelected(challengeId ?? null), [challengeId]);
  useEffect(() => setDay(today), [today]);

  const active = useMemo(() => (list ?? []).filter((c) => !c.archived), [list]);
  const due = active.filter((c) => isScheduledOn(c, day) || c.entries[day]);
  const rest = active.filter((c) => !isScheduledOn(c, day) && !c.entries[day] && day >= c.startDate);
  const doneToday = due.filter((c) => ['done', 'skipped'].includes(stateOn(c, day, today))).length;
  const sel = (list ?? []).find((c) => c.id === selected) ?? null;
  const name = useApp((s) => s.settings?.experience.addressAs);
  const hour = new Date().getHours();
  const greet =
    hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Challenges"
        subtitle={`Build habits one day at a time — check in, keep your streak, and let ${ai()} coach you.`}
        actions={
          <NewMenu today={today} onPick={(draft) => setEditing({ draft })} onPlan={() => setPlanning(true)} />
        }
      />
      <div className="flex min-h-0 flex-1 gap-4 px-8 pb-8">
        <div className="min-w-0 flex-1 overflow-y-auto">
          {!list ? (
            <Spinner />
          ) : active.length === 0 && tab !== 'all' ? (
            <EmptyState
              icon={<Flame className="size-5" />}
              title="Start your first challenge"
              action={
                <NewMenu
                  today={today}
                  onPick={(draft) => setEditing({ draft })}
                  onPlan={() => setPlanning(true)}
                />
              }
            >
              Pick a template like “Read every day” or “Drink water”, or tell {ai()} your goal and it suggests
              a plan. You can also just say in chat: “start a 30-day reading challenge, 20 pages a day, remind
              me at 9pm”.
            </EmptyState>
          ) : (
            <>
              <div className="mb-4 flex items-center justify-between">
                <Segmented
                  label="View"
                  value={tab}
                  onChange={setTab}
                  options={[
                    { value: 'today', label: 'Today' },
                    { value: 'all', label: 'All challenges' },
                    { value: 'insights', label: 'Insights' },
                  ]}
                />
                {tab === 'all' && (
                  <label className="flex items-center gap-2 text-[0.8em] text-muted">
                    <input
                      type="checkbox"
                      checked={showArchived}
                      onChange={(e) => setShowArchived(e.target.checked)}
                    />{' '}
                    Show archived
                  </label>
                )}
              </div>

              {tab === 'today' && (
                <div className="stagger space-y-4">
                  <section className="panel flex items-center gap-6 rounded-2xl p-5">
                    <RingMeter left={due.length ? (doneToday / due.length) * 100 : null} label={`${doneToday} of ${due.length} done`} size={96} caption="done" color={due.length && doneToday === due.length ? 'var(--success)' : 'var(--accent)'} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[0.86em] text-muted">
                        {greet}
                        {name ? `, ${name}` : ''}
                      </div>
                      <div className="text-gradient text-[1.6em] font-semibold tracking-tight">
                        {day === today
                          ? due.length && doneToday === due.length
                            ? 'Perfect day! 🏆'
                            : 'Today’s check-ins'
                          : niceDay(day, today)}
                      </div>
                      <div className="mt-3">
                        <WeekStrip list={active} today={today} day={day} onPick={setDay} />
                      </div>
                    </div>
                  </section>
                  {due.length === 0 ? (
                    <p className="py-6 text-center text-[0.9em] text-faint">
                      Nothing scheduled for {niceDay(day, today).toLowerCase()} — enjoy the rest day 🌿
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {due.map((c) => (
                        <ChallengeRow
                          key={c.id}
                          c={c}
                          day={day}
                          today={today}
                          onOpen={() => setSelected(c.id)}
                        />
                      ))}
                    </ul>
                  )}
                  {rest.length > 0 && (
                    <p className="text-[0.78em] text-faint">
                      Rest day for: {rest.map((c) => `${c.emoji} ${c.title}`).join(', ')}
                    </p>
                  )}
                </div>
              )}

              {tab === 'all' && (
                <div className="stagger grid grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-4">
                  {(list ?? [])
                    .filter((c) => showArchived || !c.archived)
                    .map((c) => {
                      const s = stats(c, today);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setSelected(c.id)}
                          className={cx(
                            'panel panel-hover rounded-2xl p-4 text-left',
                            c.id === selected && 'border-accent/50',
                            c.archived && 'opacity-60',
                          )}
                          data-testid={`challenge-card-${c.title}`}
                        >
                          <div className="flex items-start gap-3">
                            <span className="text-[1.6em]">{c.emoji}</span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-semibold text-fg">{c.title}</div>
                              <div className="text-[0.76em] text-muted">
                                {targetLabel(c)} · {scheduleLabel(c)}
                              </div>
                            </div>
                            {c.archived ? (
                              <Badge>archived</Badge>
                            ) : s.isFinished ? (
                              <Badge tone="success">finished</Badge>
                            ) : s.isUpcoming ? (
                              <Badge tone="info">upcoming</Badge>
                            ) : null}
                          </div>
                          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-3">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${(c.durationDays ? s.completionProgress : s.successRate) * 100}%`,
                                background: c.color,
                              }}
                            />
                          </div>
                          <div className="mt-2 flex justify-between text-[0.74em] text-muted">
                            <span>
                              {c.durationDays
                                ? `Day ${Math.min(Math.max(s.dayNumber, 0), c.durationDays)}/${c.durationDays}`
                                : `Day ${s.dayNumber}`}
                            </span>
                            <span>
                              🔥 {s.currentStreak} · {Math.round(s.successRate * 100)}%
                            </span>
                          </div>
                        </button>
                      );
                    })}
                </div>
              )}

              {tab === 'insights' && <Insights list={active} today={today} onOpen={setSelected} />}
            </>
          )}
        </div>
        {sel && (
          <Detail
            c={sel}
            today={today}
            onClose={() => setSelected(null)}
            onEdit={() => {
              const { id: _i, entries: _e, archived: _a, createdAt: _c, updatedAt: _u, ...draft } = sel;
              setEditing({ draft, id: sel.id });
            }}
          />
        )}
      </div>
      {editing && (
        <ChallengeEditor
          initial={editing.draft}
          id={editing.id}
          onClose={() => setEditing(null)}
          onSaved={(c) => {
            setEditing(null);
            setSelected(c.id);
          }}
        />
      )}
      {planning && (
        <Planner
          onClose={() => setPlanning(false)}
          onEdit={(draft) => (setPlanning(false), setEditing({ draft }))}
        />
      )}
    </div>
  );
}

function Insights({
  list,
  today,
  onOpen,
}: {
  list: Challenge[];
  today: string;
  onOpen: (id: string) => void;
}) {
  const { navigate, loadMessages, toast } = useApp();
  const firstStart = list.reduce((m, c) => (c.startDate < m ? c.startDate : m), today);
  // Only days since the first challenge started (earlier days had nothing due).
  const series = dailyCompletion(list, 30, today).filter((x) => x.day >= firstStart);
  const ranked = [...list]
    .map((c) => ({ c, s: stats(c, today) }))
    .sort((a, b) => b.s.successRate - a.s.successRate);
  const perfect = series.filter((x) => x.due > 0 && x.done === x.due).length;
  const best = Math.max(0, ...ranked.map((r) => r.s.currentStreak));
  return (
    <div className="stagger space-y-4" data-testid="challenge-insights">
      <div className="grid grid-cols-4 gap-4">
        {[
          ['Active', String(list.filter((c) => stats(c, today).isActive).length)],
          ['Best streak', `🔥 ${best}`],
          ['30-day success', `${Math.round(successRateLast(list, 30, today) * 100)}%`],
          ['Perfect days', `🏆 ${perfect}`],
        ].map(([l, v]) => (
          <div key={l} className="panel rounded-2xl p-4">
            <div className="text-[0.8em] text-muted">{l}</div>
            <div className="mt-2 text-[1.7em] font-semibold tabular-nums text-fg">{v}</div>
          </div>
        ))}
      </div>
      <section className="panel rounded-2xl p-5">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="font-semibold text-fg">Daily completion</h3>
          <span className="text-[0.78em] text-faint">Last 30 days · share of due challenges done</span>
        </div>
        <AreaChart
          height={190}
          ariaLabel="Share of challenges completed per day, last 30 days"
          format={(n) => `${Math.round(n)}%`}
          xLabelEvery={5}
          points={series.map((x) => ({
            key: x.day,
            label: new Date(`${x.day}T12:00:00`).toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
            }),
            value: x.rate === null ? 0 : Math.round(x.rate * 100),
            detail: <div>{x.due ? `${x.done} of ${x.due} done` : 'Nothing due'}</div>,
          }))}
        />
      </section>
      <section className="panel rounded-2xl p-5">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-2 font-semibold text-fg">
            <Trophy className="size-4 text-warning" /> Leaderboard
          </h3>
          <Button
            size="sm"
            icon={<MessageCircleHeart className="size-3.5" />}
            onClick={async () => {
              try {
                const { conversationId } = await call('challenges:coach', {});
                navigate({ name: 'chat', conversationId });
                void loadMessages(conversationId);
              } catch (e) {
                toast(errorInfo(e).message, 'error');
              }
            }}
          >
            Weekly review with coach
          </Button>
        </div>
        <ol className="space-y-2">
          {ranked.map(({ c, s }, i) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => onOpen(c.id)}
                className="flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-surface-3/60"
              >
                <span className="w-6 text-center">{i < 3 ? ['🥇', '🥈', '🥉'][i] : i + 1}</span>
                <span className="text-[1.1em]">{c.emoji}</span>
                <span className="min-w-0 flex-1 truncate text-[0.9em] text-fg">{c.title}</span>
                <span className="w-32">
                  <span className="block h-1.5 overflow-hidden rounded-full bg-surface-3">
                    <span
                      className="block h-full rounded-full"
                      style={{ width: `${s.successRate * 100}%`, background: c.color }}
                    />
                  </span>
                </span>
                <span className="w-12 text-right text-[0.86em] font-semibold tabular-nums text-fg">
                  {Math.round(s.successRate * 100)}%
                </span>
              </button>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

/** Dashboard card: today's challenges with one-tap check-ins. */
export function TodayChallengesCard() {
  const { navigate } = useApp();
  const { list, today } = useChallenges();
  const due = (list ?? []).filter((c) => isScheduledOn(c, today));
  if (!due.length) return null;
  const done = due.filter((c) => ['done', 'skipped'].includes(stateOn(c, today, today))).length;
  return (
    <section className="panel rounded-2xl p-5" data-testid="today-challenges">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2 text-[0.82em] text-muted">
          <span className="icon-tile size-6" style={{ ['--tile' as string]: 'var(--warning)' }}>
            <Flame className="size-3.5" />
          </span>
          Today’s challenges
          <span className="tabular-nums text-fg">
            {done}/{due.length}
          </span>
        </div>
        <button
          type="button"
          onClick={() => navigate({ name: 'challenges' })}
          className="text-[0.8em] text-muted hover:text-accent"
        >
          Open →
        </button>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-2">
        {due.map((c) => (
          <li
            key={c.id}
            className="flex items-center gap-3 rounded-xl border border-line bg-surface-2/40 px-3 py-2"
          >
            <span className="text-[1.2em]">{c.emoji}</span>
            <button
              type="button"
              onClick={() => navigate({ name: 'challenges', challengeId: c.id })}
              className="min-w-0 flex-1 truncate text-left text-[0.88em] text-fg hover:text-accent"
            >
              {c.title}
              {stats(c, today).currentStreak > 0 && (
                <span className="ml-1.5 text-[0.86em] text-warning">🔥{stats(c, today).currentStreak}</span>
              )}
            </button>
            <CheckInControls c={c} day={today} compact />
          </li>
        ))}
      </ul>
    </section>
  );
}
