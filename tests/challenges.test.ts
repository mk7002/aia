import { afterEach, describe, expect, it } from 'vitest';
import {
  addDays,
  dailyCompletion,
  daysBetween,
  isoWeekday,
  isScheduledOn,
  newChallengeDraft,
  scheduleLabel,
  stateOn,
  stats,
  successRateLast,
  targetLabel,
  type Challenge,
  type ChallengeDraft,
} from '../src/shared/challenges';
import { ChallengeService, validateChallenge } from '../src/main/challenges/challengeService';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { generateBriefing } from '../src/main/jarvis/briefing';
import { createFakeFetch, sseEvents, sseResponse } from './helpers/fakeAnthropic';
import { approveAll, createTestApp, toolContext } from './helpers/app';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const mk = (over: Partial<Challenge> = {}): Challenge => ({
  ...newChallengeDraft('2026-11-01', { title: 'Walk' }),
  id: 'c1',
  entries: {},
  archived: false,
  createdAt: '',
  updatedAt: '',
  ...over,
});
const done = (value?: number) => ({ status: 'done' as const, value: value ?? null, updatedAt: '' });
const failed = { status: 'failed' as const, updatedAt: '' };

describe('challenge logic (ported from 365Days)', () => {
  it('does calendar maths across months and DST', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30'); // EU DST change
    expect(daysBetween('2026-01-01', '2026-12-31')).toBe(364);
    expect(isoWeekday('2026-11-23')).toBe(1); // Monday
    expect(isoWeekday('2026-11-22')).toBe(7); // Sunday
  });

  it('schedules daily, weekdays and every-N-days within the duration', () => {
    const daily = mk({ durationDays: 3 });
    expect(['2026-10-31', '2026-11-01', '2026-11-03', '2026-11-04'].map((d) => isScheduledOn(daily, d))).toEqual([false, true, true, false]);
    const mwf = mk({ scheduleType: 'weekdays', weekdays: [1, 3, 5], durationDays: null });
    expect(isScheduledOn(mwf, '2026-11-02')).toBe(true); // Mon
    expect(isScheduledOn(mwf, '2026-11-03')).toBe(false); // Tue
    expect(scheduleLabel(mwf)).toBe('Mon, Wed, Fri');
    expect(scheduleLabel(mk({ scheduleType: 'weekdays', weekdays: [1, 2, 3, 4, 5] }))).toBe('Mon – Fri');
    const every3 = mk({ scheduleType: 'interval', intervalDays: 3 });
    expect(['2026-11-01', '2026-11-02', '2026-11-04'].map((d) => isScheduledOn(every3, d))).toEqual([true, false, true]);
  });

  it('computes day states, streaks and success rate like the app', () => {
    // Nov 1–6: done, done, missed, done, done, (today 6) pending
    const c = mk({ entries: { '2026-11-01': done(), '2026-11-02': done(), '2026-11-04': done(), '2026-11-05': done() } });
    const today = '2026-11-06';
    expect(stateOn(c, '2026-11-03', today)).toBe('missed');
    expect(stateOn(c, today, today)).toBe('pending');
    expect(stateOn(c, '2026-11-07', today)).toBe('upcoming');
    const s = stats(c, today);
    expect(s).toMatchObject({ doneCount: 4, failedCount: 1, currentStreak: 2, bestStreak: 2, dayNumber: 6, daysLeft: 25, isActive: true });
    expect(s.successRate).toBeCloseTo(0.8);
    // Checking in today extends the streak.
    expect(stats({ ...c, entries: { ...c.entries, [today]: done() } }, today).currentStreak).toBe(3);
  });

  it('handles measurable targets: partial days and at-most limits', () => {
    const walk = mk({ type: 'measurable', target: 4000, unit: 'steps', entries: { '2026-11-01': done(5000), '2026-11-02': done(2500), '2026-11-03': { ...failed, value: 0 } } });
    expect(targetLabel(walk)).toBe('≥ 4,000 steps');
    expect(['2026-11-01', '2026-11-02', '2026-11-03'].map((d) => stateOn(walk, d, '2026-11-04'))).toEqual(['done', 'partial', 'failed']);
    const screen = mk({ type: 'measurable', goalKind: 'atMost', target: 2, unit: 'hours', entries: { '2026-11-01': done(1.5) } });
    expect(stateOn(screen, '2026-11-01', '2026-11-02')).toBe('done');
    // A half-done measurable day today doesn't count yet.
    const today = mk({ type: 'measurable', target: 8, unit: 'glasses', entries: { '2026-11-06': done(3) } });
    expect(stats(today, '2026-11-06')).toMatchObject({ todayState: 'partial' });
    expect(stats(today, '2026-11-06').failedCount).toBe(5);
  });

  it('aggregates success rate and daily completion across challenges', () => {
    const a = mk({ entries: { '2026-11-05': done(), '2026-11-06': done() } });
    const b = mk({ id: 'c2', entries: { '2026-11-05': failed, '2026-11-06': done() } });
    expect(successRateLast([a, b], 2, '2026-11-06')).toBeCloseTo(0.75);
    expect(dailyCompletion([a, b], 2, '2026-11-06')).toEqual([
      { day: '2026-11-05', rate: 0.5, done: 1, due: 2 },
      { day: '2026-11-06', rate: 1, done: 2, due: 2 },
    ]);
  });

  it('validates drafts', () => {
    expect(() => validateChallenge({ startDate: '2026-11-01' })).toThrow(/name/);
    expect(() => validateChallenge({ title: 'x', startDate: '2026-02-30' })).toThrow(/YYYY-MM-DD/);
    expect(() => validateChallenge({ title: 'x', startDate: '2026-11-01', scheduleType: 'weekdays', weekdays: [] })).toThrow(/at least one day/);
    expect(() => validateChallenge({ title: 'x', startDate: '2026-11-01', reminders: [{ time: '25:00' }] })).toThrow(/HH:MM/);
    expect(validateChallenge({ title: 'x', startDate: '2026-11-01', weekdays: [3, 1, 3] }).weekdays).toEqual([1, 3]);
  });
});

describe('challenge service', () => {
  async function svcAt(iso: string) {
    const notes: Array<[string, string]> = [];
    const t = await createTestApp({ notify: (a, b) => notes.push([a, b]) });
    cleanups.push(t.cleanup);
    let now = new Date(iso);
    const svc = new ChallengeService(t.app, () => now);
    return { t, svc, notes, setNow: (d: string) => (now = new Date(d)) };
  }

  it('creates, checks in (with rules), adds values, archives, duplicates and deletes', async () => {
    const { svc } = await svcAt('2026-11-06T09:00:00');
    const c = svc.save(undefined, newChallengeDraft('2026-11-01', { title: 'Drink water', type: 'measurable', target: 8, unit: 'glasses' }));
    expect(svc.find('water')?.id).toBe(c.id);
    expect(() => svc.checkIn(c.id, '2026-11-07', { status: 'done' })).toThrow(/future/);
    expect(() => svc.checkIn(c.id, '2026-10-30', { status: 'done' })).toThrow(/starts on/);
    svc.addValue(c.id, '2026-11-06', 3);
    let cur = svc.addValue(c.id, '2026-11-06', 6, 'after lunch');
    expect(cur.entries['2026-11-06']).toMatchObject({ status: 'done', value: 9, note: 'after lunch' });
    cur = svc.checkIn(c.id, '2026-11-05', { status: 'done', value: 0 });
    expect(cur.entries['2026-11-05']!.status).toBe('failed');
    cur = svc.checkIn(c.id, '2026-11-05', { status: null });
    expect(cur.entries['2026-11-05']).toBeUndefined();
    expect(svc.setArchived(c.id, true).archived).toBe(true);
    expect(svc.list()).toHaveLength(0);
    expect(svc.list({ includeArchived: true })).toHaveLength(1);
    const copy = svc.duplicate(c.id);
    expect(copy).toMatchObject({ title: 'Drink water (copy)', startDate: '2026-11-06', entries: {} });
    svc.delete(c.id);
    expect(() => svc.get(c.id)).toThrow(/not found/);
  });

  it('reminds once per time, only when the day is not checked in, and within 2 hours', async () => {
    const { svc, notes, setNow } = await svcAt('2026-11-06T06:00:00');
    const c = svc.save(undefined, newChallengeDraft('2026-11-01', { title: 'Read', emoji: '📚', reminders: [{ time: '07:00', enabled: true }, { time: '21:00', enabled: true }] }));
    expect(svc.tick()).toBe(0);
    setNow('2026-11-06T07:00:30');
    expect(svc.tick()).toBe(1);
    expect(notes[0]![0]).toBe('📚 Read');
    expect(notes[0]![1]).toMatch(/Day 6 of 30/);
    expect(svc.tick()).toBe(0); // not again
    svc.checkIn(c.id, '2026-11-06', { status: 'done' });
    setNow('2026-11-06T21:01:00');
    expect(svc.tick()).toBe(0); // already done today
    // Next day: FRIDAY opened at 23:30, long after 21:00 — no stale reminder; the 07:00 one also passed.
    setNow('2026-11-07T23:30:00');
    expect(svc.tick()).toBe(0);
  });

  it('celebrates a perfect day', async () => {
    const { t, svc } = await svcAt('2026-11-06T10:00:00');
    const a = svc.save(undefined, newChallengeDraft('2026-11-01', { title: 'A' }));
    const b = svc.save(undefined, newChallengeDraft('2026-11-01', { title: 'B' }));
    svc.checkIn(a.id, '2026-11-06', { status: 'done' });
    expect(t.events.some((e) => e.type === 'challenge_celebrate')).toBe(false);
    svc.checkIn(b.id, '2026-11-06', { status: 'done' });
    expect(t.events.find((e) => e.type === 'challenge_celebrate')).toMatchObject({ kind: 'perfect_day', count: 2 });
  });
});

describe('challenges from chat, the AI planner and coach', () => {
  it('Claude can create a challenge and check in from chat', async () => {
    const t = await createTestApp();
    cleanups.push(t.cleanup);
    const ctx = toolContext(t.app);
    const created = await t.app.registry.execute('create_challenge', { title: 'Read every day', emoji: '📚', type: 'measurable', target: 20, unit: 'pages', durationDays: 66, reminderTimes: ['21:00'] }, ctx, approveAll);
    expect(created.content).toMatch(/Created: 📚 “Read every day”.*≥ 20 pages.*day 1 of 66/);
    expect(created.content).toMatch(/reminders at 21:00/);
    const logged = await t.app.registry.execute('check_in_challenge', { challenge: 'read', add: 12 }, ctx, approveAll);
    expect(logged.content).toMatch(/today: partial \(12 pages\)/);
    await t.app.registry.execute('check_in_challenge', { challenge: 'Read every day', add: 10 }, ctx, approveAll);
    const list = await t.app.registry.execute('list_challenges', {}, ctx, approveAll);
    expect(list.content).toMatch(/today: done \(22 pages\)/);
    expect((await t.app.registry.execute('check_in_challenge', { challenge: 'nope' }, ctx, approveAll)).content).toMatch(/No challenge called/);
    const bad = await t.app.registry.execute('create_challenge', { title: 'x', reminderTimes: ['9pm'] }, ctx, approveAll);
    expect(bad.isError).toBe(true);
  });

  it('plans challenges from a goal (unsaved) and opens a coach conversation', async () => {
    const plan = { challenges: [{ title: 'Morning run', emoji: '🏃', type: 'measurable', goalKind: 'atLeast', target: 2, unit: 'km', durationDays: 66, scheduleType: 'weekdays', weekdays: [1, 3, 5, 9], intervalDays: 1, reminderTimes: ['06:30', '7pm'], reminderMessage: 'Shoes on!', why: 'Builds base fitness.' }] };
    let reply: unknown = plan;
    const { fetch, requests } = createFakeFetch(() => sseResponse(sseEvents([{ type: 'text', text: typeof reply === 'string' ? reply : JSON.stringify(reply) }])));
    const t = await createTestApp({ fetch });
    cleanups.push(t.cleanup);
    const h = createHandlers(t.app, {} as ShellDeps);
    const invoke = async (c: string, a?: unknown) => (await dispatch(h, t.app.logger, c as never, a as never)) as { ok: boolean; data?: unknown; error?: { message: string } };

    const drafts = (await invoke('challenges:plan', { goal: 'get fit for a 10k' })).data as ChallengeDraft[];
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ title: 'Morning run', emoji: '🏃', weekdays: [1, 3, 5], reminders: [{ time: '06:30', enabled: true }], notes: 'Builds base fitness.' });
    expect(t.app.challenges.list()).toHaveLength(0); // nothing saved until the user picks

    const saved = (await invoke('challenges:save', { challenge: drafts[0] })).data as Challenge;
    await invoke('challenges:checkIn', { id: saved.id, day: t.app.challenges.today(), status: 'done', value: 3, note: 'felt great' });
    reply = 'Nice start — keep it up!';
    const { conversationId } = (await invoke('challenges:coach', { id: saved.id })).data as { conversationId: string };
    await t.app.engine.waitForIdle();
    const sent = JSON.stringify(requests.at(-1)!.body!.messages);
    expect(sent).toContain('Be my habit coach');
    expect(sent).toContain('Morning run');
    expect(sent).toContain('felt great');
    expect(t.app.conversations.messages(conversationId).at(-1)!.text).toBe('Nice start — keep it up!');
  });

  it('adds today’s challenges to the briefing', async () => {
    const t = await createTestApp();
    cleanups.push(t.cleanup);
    const today = t.app.challenges.today();
    const a = t.app.challenges.save(undefined, newChallengeDraft(today, { title: 'Meditate', emoji: '🧘' }));
    t.app.challenges.save(undefined, newChallengeDraft(today, { title: 'Walk', emoji: '🚶' }));
    let b = await generateBriefing(t.app);
    expect(b.items.find((i) => i.id === 'challenges')).toMatchObject({ title: '2 of 2 challenges left today', link: { route: 'challenges' } });
    t.app.challenges.checkIn(a.id, today, { status: 'done' });
    b = await generateBriefing(t.app);
    expect(b.items.find((i) => i.id === 'challenges')!.title).toBe('1 of 2 challenges left today');
  });
});
