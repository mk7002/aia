import type { Schedule, ScheduleRepeat } from '@shared/types';
import type { Db } from '../db/database';
import { FridayError } from '../core/errors';
import type { Logger } from '../core/logger';
import { newId, nowIso } from '../core/util';

type Row = Record<string, unknown>;

const toSchedule = (r: Row): Schedule => ({
  id: String(r.id),
  kind: r.kind as Schedule['kind'],
  title: String(r.title),
  prompt: String(r.prompt ?? ''),
  nextRunAt: String(r.next_run_at),
  repeat: r.repeat as ScheduleRepeat,
  enabled: Number(r.enabled) === 1,
  lastRunAt: r.last_run_at == null ? null : String(r.last_run_at),
  lastStatus: r.last_status == null ? null : String(r.last_status),
  createdAt: String(r.created_at),
});

/** Next occurrence strictly after `now`, skipping occurrences missed while FRIDAY was closed. */
export function nextOccurrence(from: Date, repeat: ScheduleRepeat, now: Date): Date | null {
  if (repeat === 'none') return null;
  const d = new Date(from);
  for (let guard = 0; guard < 100_000; guard++) {
    if (repeat === 'hourly') d.setHours(d.getHours() + 1);
    else if (repeat === 'daily') d.setDate(d.getDate() + 1);
    else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
    else {
      do d.setDate(d.getDate() + 1);
      while (d.getDay() === 0 || d.getDay() === 6);
    }
    if (d.getTime() > now.getTime()) return d;
  }
  return null;
}

export interface SchedulerDeps {
  logger: Logger;
  /** Reminder fired (UI event + macOS notification). */
  onReminder: (s: Schedule, missed: boolean) => void;
  /** Run a scheduled FRIDAY request (creates a conversation and starts the agent). */
  runPrompt: (s: Schedule) => Promise<void>;
}

/** Reminders and routines, persisted in the chip's database and checked every 20 seconds. */
export class SchedulerService {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private readonly db: Db,
    private readonly d: SchedulerDeps,
  ) {}

  list(): Schedule[] {
    return (this.db.prepare('SELECT * FROM schedules ORDER BY enabled DESC, next_run_at ASC').all() as Row[]).map(toSchedule);
  }

  get(id: string): Schedule {
    const r = this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new FridayError('not_found', 'Routine not found');
    return toSchedule(r);
  }

  create(input: { kind: Schedule['kind']; title: string; prompt?: string; at: string; repeat: ScheduleRepeat }, now = new Date()): Schedule {
    const at = new Date(input.at);
    if (Number.isNaN(at.getTime())) throw new FridayError('validation', 'Invalid date/time');
    const title = input.title.trim().slice(0, 200);
    if (!title) throw new FridayError('validation', 'A title is required');
    const prompt = (input.prompt ?? '').trim();
    if (input.kind === 'prompt' && !prompt) throw new FridayError('validation', 'A scheduled request needs the text FRIDAY should run');
    let first = at;
    if (at.getTime() <= now.getTime() - 60_000) {
      const next = nextOccurrence(at, input.repeat, now);
      if (!next) throw new FridayError('validation', 'That time is in the past');
      first = next;
    }
    const id = newId();
    this.db
      .prepare('INSERT INTO schedules (id, kind, title, prompt, next_run_at, repeat, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
      .run(id, input.kind, title, prompt.slice(0, 4000), first.toISOString(), input.repeat, nowIso());
    this.d.logger.info('task', 'routine.created', `${input.kind === 'reminder' ? 'Reminder' : 'Routine'} "${title}" scheduled for ${first.toISOString()} (${input.repeat})`);
    return this.get(id);
  }

  setEnabled(id: string, enabled: boolean): Schedule {
    this.db.prepare('UPDATE schedules SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
    return this.get(id);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM schedules WHERE id = ?').run(id);
  }

  /** Fire everything that is due. Missed occurrences (FRIDAY was closed) fire once, flagged as missed. */
  async tick(now = new Date()): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    let fired = 0;
    try {
      const due = (this.db.prepare('SELECT * FROM schedules WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at').all(now.toISOString()) as Row[]).map(toSchedule);
      for (const s of due) {
        const missed = now.getTime() - new Date(s.nextRunAt).getTime() > 2 * 60_000;
        const next = nextOccurrence(new Date(s.nextRunAt), s.repeat, now);
        let status = 'fired';
        try {
          if (s.kind === 'reminder') this.d.onReminder(s, missed);
          else await this.d.runPrompt(s);
        } catch (err) {
          status = `failed: ${(err as Error).message}`;
          this.d.logger.error('task', 'routine.failed', `Routine "${s.title}" failed: ${(err as Error).message}`);
        }
        this.db
          .prepare('UPDATE schedules SET last_run_at = ?, last_status = ?, next_run_at = ?, enabled = ? WHERE id = ?')
          .run(now.toISOString(), missed ? `${status} (late)` : status, (next ?? new Date(s.nextRunAt)).toISOString(), next ? 1 : 0, s.id);
        this.d.logger.info('task', 'routine.fired', `${s.kind === 'reminder' ? 'Reminder' : 'Routine'} "${s.title}" ${missed ? 'fired late' : 'fired'}`);
        fired++;
      }
    } finally {
      this.ticking = false;
    }
    return fired;
  }

  start(intervalMs = 20_000): void {
    this.stop();
    void this.tick();
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
