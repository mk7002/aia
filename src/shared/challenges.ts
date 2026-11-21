/**
 * Challenges: N-day habit challenges with daily check-ins, streaks and stats.
 * Shared by the main process (storage, reminders, tools) and the UI (calendar, stats).
 * Dates are local calendar days as "YYYY-MM-DD" keys; arithmetic uses UTC so DST never shifts a day.
 */

export type TrackType = 'check' | 'measurable';
export type GoalKind = 'atLeast' | 'atMost';
export type ScheduleType = 'daily' | 'weekdays' | 'interval';
export type EntryStatus = 'done' | 'failed' | 'skipped';
export type DayState = 'done' | 'partial' | 'failed' | 'skipped' | 'missed' | 'pending' | 'upcoming' | 'off';

export interface ChallengeReminder {
  /** "HH:MM", 24-hour local time. */
  time: string;
  enabled: boolean;
}

export interface ChallengeEntry {
  status: EntryStatus;
  value?: number | null;
  note?: string;
  updatedAt: string;
}

export interface ChallengeDraft {
  title: string;
  emoji: string;
  color: string;
  type: TrackType;
  goalKind: GoalKind;
  target: number;
  unit: string;
  /** YYYY-MM-DD */
  startDate: string;
  /** null = forever. */
  durationDays: number | null;
  scheduleType: ScheduleType;
  /** ISO weekdays, 1 = Monday … 7 = Sunday. */
  weekdays: number[];
  intervalDays: number;
  reminders: ChallengeReminder[];
  reminderMessage: string;
  notes: string;
}

export interface Challenge extends ChallengeDraft {
  id: string;
  entries: Record<string, ChallengeEntry>;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------- dates

const pad = (n: number) => String(n).padStart(2, '0');
export const dateKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toUtc = (key: string): number => {
  const [y, m, d] = key.split('-').map(Number);
  return Date.UTC(y!, m! - 1, d!);
};
const fromUtc = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
export const addDays = (key: string, n: number): string => fromUtc(toUtc(key) + n * 86_400_000);
export const daysBetween = (a: string, b: string): number => Math.round((toUtc(b) - toUtc(a)) / 86_400_000);
/** 1 = Monday … 7 = Sunday. */
export const isoWeekday = (key: string): number => ((new Date(toUtc(key)).getUTCDay() + 6) % 7) + 1;
export const isDateKey = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUtc(toUtc(s)) === s;

// ---------------------------------------------------------------- schedule

export const endDate = (c: ChallengeDraft): string | null => (c.durationDays == null ? null : addDays(c.startDate, c.durationDays - 1));

export function isInRange(c: ChallengeDraft, day: string): boolean {
  if (day < c.startDate) return false;
  const e = endDate(c);
  return !(e && day > e);
}

export function isScheduledOn(c: ChallengeDraft, day: string): boolean {
  if (!isInRange(c, day)) return false;
  if (c.scheduleType === 'weekdays') return c.weekdays.includes(isoWeekday(day));
  if (c.scheduleType === 'interval') return daysBetween(c.startDate, day) % Math.max(1, c.intervalDays) === 0;
  return true;
}

/** Scheduled days from the start up to and including `until` (capped at the end date). */
export function scheduledDaysUntil(c: ChallengeDraft, until: string): string[] {
  const e = endDate(c);
  const last = e && e < until ? e : until;
  const out: string[] = [];
  for (let d = c.startDate; d <= last; d = addDays(d, 1)) if (isScheduledOn(c, d)) out.push(d);
  return out;
}

// ---------------------------------------------------------------- day state

export const meetsTarget = (c: ChallengeDraft, value: number): boolean => (c.goalKind === 'atLeast' ? value >= c.target : value <= c.target);

/** 0..1 progress of a logged value toward the target. */
export function valueProgress(c: ChallengeDraft, value: number): number {
  if (c.target <= 0) return value > 0 ? 1 : 0;
  if (c.goalKind === 'atLeast') return Math.min(1, Math.max(0, value / c.target));
  return value <= c.target ? 1 : Math.min(1, Math.max(0, c.target / value));
}

export function stateOn(c: Challenge, day: string, today: string): DayState {
  if (!isScheduledOn(c, day)) return 'off';
  const e = c.entries[day];
  if (!e) return day > today ? 'upcoming' : day === today ? 'pending' : 'missed';
  if (e.status === 'done') return c.type === 'measurable' && e.value != null && !meetsTarget(c, e.value) ? 'partial' : 'done';
  if (e.status === 'failed') return c.type === 'measurable' && (e.value ?? 0) > 0 && c.goalKind === 'atLeast' ? 'partial' : 'failed';
  return 'skipped';
}

/** Whether `day` has a final outcome (today counts once it's a success or explicitly failed). */
export function countsTowardStats(c: Challenge, day: string, today: string): boolean {
  const s = stateOn(c, day, today);
  if (s === 'off' || s === 'pending' || s === 'upcoming' || s === 'skipped') return false;
  if (day === today && c.type === 'measurable' && s !== 'done') return c.entries[day]?.status === 'failed' && c.entries[day]?.value == null;
  return true;
}

// ---------------------------------------------------------------- stats

export interface ChallengeStats {
  doneCount: number;
  failedCount: number;
  /** 0..1 */
  successRate: number;
  currentStreak: number;
  bestStreak: number;
  totalScheduled: number | null;
  /** 0..1 elapsed (by scheduled days). */
  timeProgress: number;
  /** 0..1 completed successfully. */
  completionProgress: number;
  /** -1 when forever. */
  daysLeft: number;
  /** Day number of today inside the challenge (1-based). */
  dayNumber: number;
  isUpcoming: boolean;
  isFinished: boolean;
  isActive: boolean;
  totalLogged: number;
  todayState: DayState;
}

export function stats(c: Challenge, today: string): ChallengeStats {
  const scheduled = scheduledDaysUntil(c, today);
  const counted = scheduled.filter((d) => countsTowardStats(c, d, today));
  const doneCount = counted.filter((d) => stateOn(c, d, today) === 'done').length;
  const failedCount = counted.filter((d) => ['failed', 'missed', 'partial'].includes(stateOn(c, d, today))).length;
  let currentStreak = 0;
  for (const d of [...scheduled].reverse()) {
    if (!countsTowardStats(c, d, today)) continue;
    if (stateOn(c, d, today) === 'done') currentStreak++;
    else break;
  }
  let bestStreak = 0;
  let run = 0;
  for (const d of scheduled) {
    if (!countsTowardStats(c, d, today)) continue;
    if (stateOn(c, d, today) === 'done') bestStreak = Math.max(bestStreak, ++run);
    else run = 0;
  }
  const e = endDate(c);
  const totalScheduled = e ? scheduledDaysUntil(c, e).length : null;
  const successRate = counted.length ? doneCount / counted.length : 0;
  const isUpcoming = today < c.startDate;
  const isFinished = !!e && today > e;
  let daysLeft = -1;
  if (e) daysLeft = today > e ? 0 : daysBetween(today < c.startDate ? c.startDate : today, e) + 1;
  return {
    doneCount,
    failedCount,
    successRate,
    currentStreak,
    bestStreak,
    totalScheduled,
    timeProgress: totalScheduled ? Math.min(1, scheduled.length / totalScheduled) : 0,
    completionProgress: totalScheduled ? Math.min(1, doneCount / totalScheduled) : successRate,
    daysLeft,
    dayNumber: daysBetween(c.startDate, today) + 1,
    isUpcoming,
    isFinished,
    isActive: !c.archived && !isUpcoming && !isFinished,
    totalLogged: Object.values(c.entries).reduce((n, x) => n + (x.value ?? 0), 0),
    todayState: stateOn(c, today, today),
  };
}

/** Overall success rate over the last `days` days across challenges. */
export function successRateLast(list: Challenge[], days: number, today: string): number {
  let done = 0;
  let total = 0;
  for (let i = 0; i < days; i++) {
    const d = addDays(today, -i);
    for (const c of list) {
      if (c.archived || !countsTowardStats(c, d, today)) continue;
      total++;
      if (stateOn(c, d, today) === 'done') done++;
    }
  }
  return total ? done / total : 0;
}

/** Per-day completion share (0..1, or null when nothing was due) for the last `days` days, oldest first. */
export function dailyCompletion(list: Challenge[], days: number, today: string): Array<{ day: string; rate: number | null; done: number; due: number }> {
  const out: Array<{ day: string; rate: number | null; done: number; due: number }> = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(today, -i);
    let due = 0;
    let done = 0;
    for (const c of list) {
      if (c.archived || !isScheduledOn(c, d)) continue;
      const s = stateOn(c, d, today);
      if (s === 'skipped') continue;
      due++;
      if (s === 'done') done++;
    }
    out.push({ day: d, rate: due ? done / due : null, done, due });
  }
  return out;
}

// ---------------------------------------------------------------- labels

const fmt = (n: number) => (Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 2 }));
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function scheduleLabel(c: ChallengeDraft): string {
  if (c.scheduleType === 'weekdays') {
    const w = [...c.weekdays].sort();
    if (w.length === 7) return 'Every day';
    if (w.join() === '1,2,3,4,5') return 'Mon – Fri';
    if (w.join() === '6,7') return 'Weekends';
    return w.map((d) => DAY_NAMES[d - 1]).join(', ');
  }
  if (c.scheduleType === 'interval') return c.intervalDays <= 1 ? 'Every day' : `Every ${c.intervalDays} days`;
  return 'Every day';
}

export const durationLabel = (c: ChallengeDraft): string => (c.durationDays == null ? 'Forever' : `${c.durationDays} days`);
export const targetLabel = (c: ChallengeDraft): string => (c.type === 'check' ? 'Yes / No' : `${c.goalKind === 'atLeast' ? '≥' : '≤'} ${fmt(c.target)} ${c.unit}`.trim());
export const formatValue = (n: number, unit: string): string => `${fmt(n)} ${unit}`.trim();

// ---------------------------------------------------------------- templates & presets

export const CHALLENGE_COLORS = ['#22d3ee', '#60a5fa', '#34d399', '#f59e0b', '#a78bfa', '#f472b6', '#fb7185', '#f97316', '#2dd4bf', '#818cf8', '#facc15'];
export const CHALLENGE_EMOJIS = ['🔥', '⏰', '💼', '🚶', '🏃', '💧', '📚', '🧘', '🏋️', '🚴', '🏊', '🥗', '🍎', '🍬', '🚭', '📱', '💰', '✍️', '🎸', '🎨', '💻', '🧠', '😴', '🌅', '🙏', '🧹', '🪴', '🐶', '❤️', '⭐', '🎯', '🚀', '📝', '🗣️', '🎧', '☕'];
export const DURATION_PRESETS = [7, 14, 21, 30, 66, 90, 100, 365];

type T = Partial<ChallengeDraft> & Pick<ChallengeDraft, 'title' | 'emoji'>;
const tpl = (t: T): T => t;
export const CHALLENGE_TEMPLATES: T[] = [
  tpl({ emoji: '⏰', title: 'Wake up at 5 AM', color: CHALLENGE_COLORS[5], reminders: [{ time: '05:00', enabled: true }] }),
  tpl({ emoji: '💼', title: 'Reach office by 9 AM', color: CHALLENGE_COLORS[4], scheduleType: 'weekdays', weekdays: [1, 2, 3, 4, 5], durationDays: null, reminders: [{ time: '08:15', enabled: true }] }),
  tpl({ emoji: '🚶', title: 'Daily walk', color: CHALLENGE_COLORS[2], type: 'measurable', target: 4000, unit: 'steps', reminders: [{ time: '19:00', enabled: true }] }),
  tpl({ emoji: '💧', title: 'Drink water', color: CHALLENGE_COLORS[0], type: 'measurable', target: 8, unit: 'glasses', reminders: [{ time: '10:00', enabled: true }] }),
  tpl({ emoji: '📚', title: 'Read every day', color: CHALLENGE_COLORS[7], type: 'measurable', target: 20, unit: 'pages', durationDays: 66, reminders: [{ time: '21:00', enabled: true }] }),
  tpl({ emoji: '🧘', title: 'Meditate', color: CHALLENGE_COLORS[8], type: 'measurable', target: 10, unit: 'min', durationDays: 21, reminders: [{ time: '06:30', enabled: true }] }),
  tpl({ emoji: '🏋️', title: 'Workout', color: CHALLENGE_COLORS[3], scheduleType: 'weekdays', weekdays: [1, 3, 5], durationDays: 90, reminders: [{ time: '18:00', enabled: true }] }),
  tpl({ emoji: '📱', title: 'Screen time limit', color: CHALLENGE_COLORS[9], type: 'measurable', goalKind: 'atMost', target: 2, unit: 'hours', reminders: [{ time: '22:00', enabled: true }] }),
  tpl({ emoji: '🍬', title: 'No sugar', color: CHALLENGE_COLORS[1], reminders: [{ time: '20:00', enabled: true }] }),
  tpl({ emoji: '💰', title: 'Save money', color: CHALLENGE_COLORS[10], type: 'measurable', target: 200, unit: '₹', durationDays: 365, reminders: [{ time: '21:00', enabled: true }] }),
];

export function newChallengeDraft(today: string, from: Partial<ChallengeDraft> = {}): ChallengeDraft {
  return {
    title: '',
    emoji: '🔥',
    color: CHALLENGE_COLORS[0]!,
    type: 'check',
    goalKind: 'atLeast',
    target: 1,
    unit: '',
    startDate: today,
    durationDays: 30,
    scheduleType: 'daily',
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    intervalDays: 2,
    reminders: [],
    reminderMessage: '',
    notes: '',
    ...from,
  };
}
