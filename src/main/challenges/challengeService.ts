import { z } from 'zod';
import {
  CHALLENGE_COLORS,
  CHALLENGE_EMOJIS,
  dateKey,
  formatValue,
  isDateKey,
  isScheduledOn,
  newChallengeDraft,
  scheduleLabel,
  stats,
  targetLabel,
  type Challenge,
  type ChallengeDraft,
  type ChallengeEntry,
  type EntryStatus,
} from '@shared/challenges';
import { FridayError } from '../core/errors';
import { newId, nowIso } from '../core/util';
import type { FridayApp } from '../services/app';

type Row = Record<string, unknown>;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour) for reminder times');

export const DraftSchema = z.object({
  title: z.string({ error: 'Give the challenge a name' }).trim().min(1, 'Give the challenge a name').max(80),
  emoji: z.string().trim().min(1).max(16).default('🔥'),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default(CHALLENGE_COLORS[0]!),
  type: z.enum(['check', 'measurable']).default('check'),
  goalKind: z.enum(['atLeast', 'atMost']).default('atLeast'),
  target: z.coerce.number().min(0).max(1_000_000_000).default(1),
  unit: z.string().trim().max(30).default(''),
  startDate: z.string().refine(isDateKey, 'Start date must be YYYY-MM-DD'),
  durationDays: z.number().int().min(1).max(3650).nullable().default(30),
  scheduleType: z.enum(['daily', 'weekdays', 'interval']).default('daily'),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).default([1, 2, 3, 4, 5, 6, 7]),
  intervalDays: z.number().int().min(1).max(365).default(2),
  reminders: z.array(z.object({ time, enabled: z.boolean().default(true) })).max(6).default([]),
  reminderMessage: z.string().max(200).default(''),
  notes: z.string().max(4000).default(''),
});

export function validateChallenge(raw: unknown): ChallengeDraft {
  const r = DraftSchema.safeParse(raw);
  if (!r.success) throw new FridayError('validation', r.error.issues[0]?.message ?? 'Invalid challenge');
  const d = r.data as ChallengeDraft;
  if (d.scheduleType === 'weekdays' && !d.weekdays.length) throw new FridayError('validation', 'Pick at least one day of the week.');
  if (d.type === 'measurable' && d.target <= 0) throw new FridayError('validation', 'Set a target above zero.');
  d.weekdays = [...new Set(d.weekdays)].sort();
  return d;
}

/** A short status line used by the chat tools, the coach and the briefing. */
export function describe(c: Challenge, today: string): string {
  const s = stats(c, today);
  const where = s.isUpcoming ? `starts ${c.startDate}` : s.isFinished ? 'finished' : c.durationDays ? `day ${s.dayNumber} of ${c.durationDays}` : `day ${s.dayNumber}`;
  const v = c.entries[today]?.value;
  const todayPart = isScheduledOn(c, today) ? ` · today: ${s.todayState}${v != null ? ` (${formatValue(v, c.unit)})` : ''}` : ' · rest day today';
  return `${c.emoji} “${c.title}” (id: ${c.id}) — ${targetLabel(c)}, ${scheduleLabel(c)}, ${where}; streak ${s.currentStreak} (best ${s.bestStreak}), success ${Math.round(s.successRate * 100)}%${todayPart}${c.archived ? ' [archived]' : ''}`;
}

/**
 * Habit challenges (like the 365Days app): definitions with daily check-ins, reminders that
 * fire only when a day isn't done yet, and the data the coach and chat tools use.
 */
export class ChallengeService {
  private timer: NodeJS.Timeout | null = null;
  /** Reminders already shown, "<id>|<day>|<time>" (persisted, so a restart doesn't repeat them). */
  private fired: Set<string>;

  constructor(
    private readonly app: FridayApp,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.fired = new Set(app.kv.get<string[]>('challenges:fired') ?? []);
  }

  today(): string {
    return dateKey(this.now());
  }

  list(opts: { includeArchived?: boolean } = {}): Challenge[] {
    const rows = this.app.db.prepare(`SELECT data FROM challenges ${opts.includeArchived ? '' : 'WHERE archived = 0'} ORDER BY created_at`).all() as Row[];
    return rows.map((r) => JSON.parse(String(r.data)) as Challenge);
  }

  get(id: string): Challenge {
    const r = this.app.db.prepare('SELECT data FROM challenges WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new FridayError('not_found', 'Challenge not found');
    return JSON.parse(String(r.data)) as Challenge;
  }

  /** Find by id or title (exact, then partial among active ones). */
  find(nameOrId: string): Challenge | null {
    const all = this.list({ includeArchived: true });
    const q = nameOrId.trim().toLowerCase();
    if (!q) return null;
    return all.find((c) => c.id === nameOrId) ?? all.find((c) => c.title.toLowerCase() === q) ?? all.filter((c) => !c.archived).find((c) => c.title.toLowerCase().includes(q)) ?? null;
  }

  private write(c: Challenge): Challenge {
    this.app.db
      .prepare('INSERT INTO challenges (id, data, archived, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, archived = excluded.archived, updated_at = excluded.updated_at')
      .run(c.id, JSON.stringify(c), c.archived ? 1 : 0, c.createdAt, c.updatedAt);
    this.app.emitEvent({ type: 'challenge_updated', challenge: c });
    return c;
  }

  save(id: string | undefined, raw: unknown): Challenge {
    const d = validateChallenge(raw);
    const now = nowIso();
    if (id) {
      const c = this.write({ ...this.get(id), ...d, updatedAt: now });
      this.app.logger.info('memory', 'challenge.updated', `Updated challenge “${c.title}”`, { id });
      return c;
    }
    const c = this.write({ ...d, id: newId(), entries: {}, archived: false, createdAt: now, updatedAt: now });
    this.app.logger.info('memory', 'challenge.created', `Started challenge “${c.title}” (${c.durationDays ?? '∞'} days)`, { id: c.id });
    return c;
  }

  duplicate(id: string): Challenge {
    const c = this.get(id);
    const { id: _i, entries: _e, archived: _a, createdAt: _c, updatedAt: _u, ...draft } = c;
    return this.save(undefined, { ...draft, title: `${c.title} (copy)`.slice(0, 80), startDate: this.today() });
  }

  setArchived(id: string, archived: boolean): Challenge {
    return this.write({ ...this.get(id), archived, updatedAt: nowIso() });
  }

  delete(id: string): void {
    const c = this.get(id);
    this.app.db.prepare('DELETE FROM challenges WHERE id = ?').run(id);
    this.app.logger.info('memory', 'challenge.deleted', `Deleted challenge “${c.title}”`, { id });
    this.app.emitEvent({ type: 'challenge_deleted', id });
  }

  /** Record (or clear, with status null) a day's check-in. Future days can't be checked in. */
  checkIn(id: string, day: string, input: { status: EntryStatus | null; value?: number | null; note?: string }): Challenge {
    const c = this.get(id);
    if (!isDateKey(day)) throw new FridayError('validation', 'Day must be YYYY-MM-DD');
    if (day > this.today()) throw new FridayError('validation', 'You can’t check in for a future day.');
    if (day < c.startDate) throw new FridayError('validation', `“${c.title}” starts on ${c.startDate}.`);
    const entries = { ...c.entries };
    if (input.status === null) delete entries[day];
    else {
      let status = input.status;
      let value = input.value ?? null;
      if (c.type === 'measurable' && value != null) {
        if (!Number.isFinite(value) || value < 0) throw new FridayError('validation', 'Enter a number of 0 or more.');
        // A logged value decides the outcome (partial progress still counts as "done" for at-least goals) unless skipped.
        if (status !== 'skipped') status = c.goalKind === 'atLeast' ? (value > 0 ? 'done' : 'failed') : value <= c.target ? 'done' : 'failed';
      }
      if (c.type === 'check') value = null;
      const entry: ChallengeEntry = { status, value, updatedAt: nowIso() };
      const note = (input.note ?? entries[day]?.note ?? '').trim().slice(0, 500);
      if (note) entry.note = note;
      entries[day] = entry;
    }
    const updated = this.write({ ...c, entries, updatedAt: nowIso() });
    if (day === this.today() && input.status === 'done') this.celebrate();
    return updated;
  }

  /** Add to a day's value (e.g. "+1 glass"). */
  addValue(id: string, day: string, amount: number, note?: string): Challenge {
    const c = this.get(id);
    if (c.type !== 'measurable') throw new FridayError('validation', `“${c.title}” is a yes/no challenge.`);
    return this.checkIn(id, day, { status: 'done', value: Math.max(0, (c.entries[day]?.value ?? 0) + amount), note });
  }

  /** "Perfect day" when every challenge due today is done. */
  private celebrate(): void {
    const today = this.today();
    const due = this.list().filter((c) => isScheduledOn(c, today));
    if (due.length >= 2 && due.every((c) => stats(c, today).todayState === 'done')) this.app.emitEvent({ type: 'challenge_celebrate', kind: 'perfect_day', count: due.length });
  }

  // ---------------------------------------------------------------- reminders

  start(): void {
    this.stop();
    this.timer = setInterval(() => this.tick(), 30_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Show reminders that are due and not yet shown, for days not already checked in. */
  tick(): number {
    const now = this.now();
    const today = dateKey(now);
    const minutes = now.getHours() * 60 + now.getMinutes();
    let shown = 0;
    for (const c of this.list()) {
      if (!isScheduledOn(c, today) || c.entries[today]) continue;
      for (const r of c.reminders) {
        const [h, m] = r.time.split(':').map(Number);
        const at = h! * 60 + m!;
        if (!r.enabled || at > minutes) continue;
        const key = `${c.id}|${today}|${r.time}`;
        if (this.fired.has(key)) continue;
        this.fired.add(key);
        // Only remind within 2 hours of the time (FRIDAY may have been closed at reminder time).
        if (minutes - at > 120) continue;
        const s = stats(c, today);
        const body = c.reminderMessage.trim() || `${c.durationDays ? `Day ${s.dayNumber} of ${c.durationDays}` : `Day ${s.dayNumber}`} · ${c.type === 'measurable' ? targetLabel(c) : 'tap to check in'}${s.currentStreak ? ` · 🔥 ${s.currentStreak}-day streak` : ''}`;
        this.app.notifyUser(`${c.emoji} ${c.title}`, body, { route: 'challenges', id: c.id });
        shown++;
      }
    }
    for (const k of this.fired) if (!k.includes(`|${today}|`)) this.fired.delete(k);
    this.app.kv.set('challenges:fired', [...this.fired]);
    return shown;
  }

  // ---------------------------------------------------------------- AI planner & coach

  /** Claude drafts 1–4 challenges for a goal; returned unsaved so the user can pick and edit. */
  async plan(goal: string): Promise<ChallengeDraft[]> {
    const status = await this.app.providerStatus();
    if (!status.configured) throw new FridayError('credentials', 'Planning with AI needs a Claude connection (Settings → AI).');
    const Item = z.object({
      title: z.string(),
      emoji: z.string(),
      type: z.enum(['check', 'measurable']),
      goalKind: z.enum(['atLeast', 'atMost']),
      target: z.number(),
      unit: z.string(),
      durationDays: z.number().nullable(),
      scheduleType: z.enum(['daily', 'weekdays', 'interval']),
      weekdays: z.array(z.number()),
      intervalDays: z.number(),
      reminderTimes: z.array(z.string()),
      reminderMessage: z.string(),
      why: z.string(),
    });
    const out = await this.app.provider.generateStructuredOutput(
      {
        model: this.app.settings.get().ai.model,
        system: `You are a supportive habit coach. Turn the user's goal into 1–4 small, concrete daily habit challenges that together make progress toward it.
Prefer measurable challenges with realistic starting targets (progressive, not extreme), sensible schedules (rest days for training) and reminder times in 24h HH:MM at sensible times.
Durations: 21, 30, 66, 90 or 365 days, or null for ongoing. Weekdays are ISO numbers 1=Mon…7=Sun. Use one fitting emoji from: ${CHALLENGE_EMOJIS.join(' ')}.
"why" is one short sentence on how the challenge helps. Keep titles under 40 characters. No medical advice beyond common-sense habits.`,
        messages: [{ role: 'user', content: [{ type: 'text', text: `My goal: ${goal}` }] }],
        maxTokens: 2500,
        effort: 'low',
      },
      z.object({ challenges: z.array(Item).min(1).max(4) }),
    );
    const today = this.today();
    return out.challenges.slice(0, 4).map((x, i) => {
      const weekdays = [...new Set(x.weekdays.filter((w) => w >= 1 && w <= 7))].sort();
      const d = newChallengeDraft(today, {
        title: x.title.slice(0, 80),
        emoji: CHALLENGE_EMOJIS.includes(x.emoji) ? x.emoji : '🎯',
        color: CHALLENGE_COLORS[i % CHALLENGE_COLORS.length]!,
        type: x.type,
        goalKind: x.goalKind,
        target: x.type === 'measurable' && x.target > 0 ? x.target : 1,
        unit: x.unit.slice(0, 30),
        durationDays: x.durationDays && x.durationDays > 0 ? Math.min(3650, Math.round(x.durationDays)) : null,
        scheduleType: x.scheduleType,
        weekdays: weekdays.length ? weekdays : [1, 2, 3, 4, 5, 6, 7],
        intervalDays: Math.max(1, Math.min(365, Math.round(x.intervalDays) || 2)),
        reminders: x.reminderTimes
          .filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))
          .slice(0, 3)
          .map((t) => ({ time: t, enabled: true })),
        reminderMessage: x.reminderMessage.slice(0, 200),
        notes: x.why.slice(0, 500),
      });
      try {
        return validateChallenge(d);
      } catch {
        return d;
      }
    });
  }

  /** Context for the AI coach: the challenge(s) with stats and the last two weeks of check-ins. */
  coachBrief(id?: string): string {
    const today = this.today();
    const list = id ? [this.get(id)] : this.list();
    if (!list.length) return 'The user has no challenges yet.';
    return list
      .map((c) => {
        const days: string[] = [];
        for (let i = 13; i >= 0; i--) {
          const k = dateKey(new Date(this.now().getTime() - i * 86_400_000));
          const e = c.entries[k];
          if (!isScheduledOn(c, k) && !e) continue;
          days.push(`${k}: ${e ? `${e.status}${e.value != null ? ` ${formatValue(e.value, c.unit)}` : ''}${e.note ? ` — “${e.note.slice(0, 80)}”` : ''}` : k === today ? 'not yet' : 'missed'}`);
        }
        return `${describe(c, today)}\nNotes: ${c.notes || '—'}\nLast 14 days (scheduled days and any extra check-ins):\n${days.join('\n') || '(none yet)'}`;
      })
      .join('\n\n');
  }
}
