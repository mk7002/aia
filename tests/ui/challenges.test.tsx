// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import {
  addDays,
  dateKey,
  newChallengeDraft,
  type Challenge,
  type ChallengeDraft,
} from '../../src/shared/challenges';
import { createBridge, type FakeBridge } from './fakeBridge';

const initial = useApp.getState();
beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  useApp.setState(
    {
      ...initial,
      route: { name: 'chat', conversationId: null },
      conversations: [],
      messages: {},
      live: {},
      runErrors: {},
      approvals: [],
      toasts: [],
      challengeTick: 0,
    },
    true,
  );
});
afterEach(() => cleanup());

const today = dateKey(new Date());

function setup(
  seed: Array<Partial<Challenge> & { title: string }>,
): FakeBridge & { items: () => Challenge[] } {
  const b = createBridge();
  let items: Challenge[] = seed.map((s, i) => ({
    ...newChallengeDraft(addDays(today, -5)),
    id: `c${i + 1}`,
    entries: {},
    archived: false,
    createdAt: `2026-01-0${i + 1}`,
    updatedAt: '',
    ...s,
  }));
  const update = (c: Challenge) => {
    items = items.map((x) => (x.id === c.id ? c : x));
    b.emit({ type: 'challenge_updated', challenge: c });
    return c;
  };
  Object.assign(b.handlers, {
    'challenges:list': () => items,
    'challenges:checkIn': ({
      id,
      day,
      status,
      value,
      note,
    }: {
      id: string;
      day: string;
      status: 'done' | 'failed' | 'skipped' | null;
      value?: number;
      note?: string;
    }) => {
      const c = items.find((x) => x.id === id)!;
      const entries = { ...c.entries };
      if (status === null) delete entries[day];
      else entries[day] = { status, value: value ?? null, note, updatedAt: '' };
      return update({ ...c, entries });
    },
    'challenges:addValue': ({ id, day, amount }: { id: string; day: string; amount: number }) => {
      const c = items.find((x) => x.id === id)!;
      return update({
        ...c,
        entries: {
          ...c.entries,
          [day]: { status: 'done', value: (c.entries[day]?.value ?? 0) + amount, updatedAt: '' },
        },
      });
    },
    'challenges:save': ({ challenge }: { challenge: ChallengeDraft }) => {
      const c: Challenge = {
        ...challenge,
        id: `n${items.length + 1}`,
        entries: {},
        archived: false,
        createdAt: '2099',
        updatedAt: '',
      };
      items = [...items, c];
      b.emit({ type: 'challenge_updated', challenge: c });
      return c;
    },
    'challenges:plan': () => [
      newChallengeDraft(today, {
        title: 'Morning run',
        emoji: '🏃',
        type: 'measurable',
        target: 2,
        unit: 'km',
        notes: 'Builds base fitness.',
      }),
      newChallengeDraft(today, { title: 'Sleep by 11', emoji: '😴' }),
    ],
  });
  b.install();
  return Object.assign(b, { items: () => items });
}

async function open(
  b: FakeBridge,
  route: Parameters<ReturnType<typeof useApp.getState>['navigate']>[0] = { name: 'challenges' },
) {
  void b;
  render(<App />);
  await screen.findByTestId('friday-status');
  act(() => useApp.getState().navigate(route));
}

describe('challenges screen', () => {
  it('checks in today with one tap, logs numbers with +/-, and celebrates a perfect day', async () => {
    const b = setup([
      { title: 'No sugar', emoji: '🍬' },
      { title: 'Drink water', emoji: '💧', type: 'measurable', target: 8, unit: 'glasses' },
    ]);
    await open(b);
    const sugar = await screen.findByTestId('challenge-row-No sugar');
    await userEvent.click(within(sugar).getByRole('button', { name: 'Done: No sugar' }));
    await waitFor(() => expect(b.items()[0]!.entries[today]?.status).toBe('done'));
    expect(
      await within(screen.getByTestId('challenge-row-No sugar')).findByRole('button', {
        name: 'Done: No sugar',
        pressed: true,
      }),
    ).toBeInTheDocument();

    const water = screen.getByTestId('challenge-row-Drink water');
    for (let i = 0; i < 3; i++)
      await userEvent.click(
        within(screen.getByTestId('challenge-row-Drink water')).getByRole('button', {
          name: 'Add to Drink water',
        }),
      );
    await waitFor(() => expect(b.items()[1]!.entries[today]?.value).toBe(3));
    await userEvent.type(within(water).getByLabelText('Set Drink water value'), '8{Enter}');
    await waitFor(() => expect(b.items()[1]!.entries[today]).toMatchObject({ status: 'done', value: 8 }));
    act(() => b.emit({ type: 'challenge_celebrate', kind: 'perfect_day', count: 2 }));
    expect(await screen.findByText(/Perfect day! All 2 challenges done/)).toBeInTheDocument();
    expect(await screen.findByText('Perfect day! 🏆')).toBeInTheDocument();
  });

  it('creates a challenge from a template in the editor', async () => {
    const b = setup([]);
    await open(b);
    await userEvent.click((await screen.findAllByRole('button', { name: /New challenge/ }))[0]!);
    await userEvent.click(screen.getByRole('menuitem', { name: /Read every day/ }));
    const editor = screen.getByRole('dialog', { name: 'New challenge' });
    expect(within(editor).getByLabelText('Challenge name')).toHaveValue('Read every day');
    expect(within(editor).getByLabelText('Target')).toHaveValue(20);
    await userEvent.click(within(editor).getByRole('button', { name: 'Days of week' }));
    await userEvent.click(within(editor).getByRole('button', { name: 'Mon/Wed/Fri' }));
    await userEvent.click(within(editor).getByRole('button', { name: 'Start challenge' }));
    await waitFor(() => expect(b.calls.some((c) => c.channel === 'challenges:save')).toBe(true));
    const saved = (b.calls.find((c) => c.channel === 'challenges:save')!.req as { challenge: ChallengeDraft })
      .challenge;
    expect(saved).toMatchObject({
      title: 'Read every day',
      emoji: '📚',
      type: 'measurable',
      target: 20,
      unit: 'pages',
      durationDays: 66,
      scheduleType: 'weekdays',
      weekdays: [1, 3, 5],
      reminders: [{ time: '21:00', enabled: true }],
    });
  });

  it('plans challenges from a goal and starts the selected ones', async () => {
    const b = setup([]);
    await open(b);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Plan with FRIDAY' }))[0]!);
    const dialog = screen.getByRole('dialog', { name: 'Plan with FRIDAY' });
    await userEvent.type(within(dialog).getByLabelText('Your goal'), 'Run a 10k by March');
    await userEvent.click(within(dialog).getByRole('button', { name: /Suggest challenges/ }));
    expect(await within(dialog).findByText('Builds base fitness.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByLabelText('Select Sleep by 11'));
    await userEvent.click(within(dialog).getByRole('button', { name: /Start 1 selected/ }));
    await waitFor(() => expect(b.items().map((c) => c.title)).toEqual(['Morning run']));
  });

  it('opens details with a calendar; clicking a past day lets you fix it', async () => {
    const b = setup([
      {
        title: 'Meditate',
        emoji: '🧘',
        entries: { [addDays(today, -2)]: { status: 'done', updatedAt: '' } },
      },
    ]);
    await open(b, { name: 'challenges', challengeId: 'c1' });
    const details = await screen.findByRole('complementary', { name: 'Challenge details' });
    expect(within(details).getByText('🔥 0')).toBeInTheDocument();
    const cal = within(details).getByTestId('challenge-calendar');
    await userEvent.click(within(cal).getByRole('button', { name: `${addDays(today, -1)} Missed` }));
    const editor = within(details).getByTestId('day-editor');
    expect(editor).toHaveTextContent('Yesterday');
    await userEvent.click(within(editor).getByRole('button', { name: 'Done: Meditate' }));
    await waitFor(() => expect(b.items()[0]!.entries[addDays(today, -1)]?.status).toBe('done'));
    // Yesterday joins the day before: a 2-day streak (today is still pending, not a break).
    expect(
      await within(screen.getByRole('complementary', { name: 'Challenge details' })).findByText('🔥 2'),
    ).toBeInTheDocument();
  });

  it('shows today’s challenges on the dashboard with quick check-ins', async () => {
    const b = setup([{ title: 'Walk', emoji: '🚶' }]);
    await open(b, { name: 'dashboard' });
    const card = await screen.findByTestId('today-challenges');
    expect(card).toHaveTextContent('0/1');
    await userEvent.click(within(card).getByRole('button', { name: 'Done: Walk' }));
    await waitFor(() =>
      expect(within(screen.getByTestId('today-challenges')).getByText('1/1')).toBeInTheDocument(),
    );
  });

  it('moves recent conversations, activity and tasks out of the overview into their own tabs', async () => {
    const b = setup([]);
    const base = b.handlers['app:dashboard']!({}) as Record<string, unknown>;
    b.handlers['app:dashboard'] = () => ({
      ...base,
      recentConversations: [
        { id: 'cv1', title: 'Plan Expo docs', messageCount: 4, updatedAt: new Date().toISOString() },
      ],
      recentActivity: [
        { id: 'a1', level: 'info', summary: 'Backup finished', createdAt: new Date().toISOString() },
      ],
      activeTasks: [{ id: 't1', title: 'Build APK', status: 'running' }],
      recentCompletedTasks: [{ id: 't2', title: 'Write README', status: 'completed' }],
    });
    await open(b, { name: 'dashboard' });
    await screen.findByText('Pending approvals');
    expect(screen.queryByText('Recent conversations')).not.toBeInTheDocument();
    expect(screen.queryByText('Recent activity')).not.toBeInTheDocument();
    expect(screen.queryByText('Active tasks')).not.toBeInTheDocument();
    const tabs = screen.getByRole('group', { name: 'Dashboard view' });
    await userEvent.click(within(tabs).getByRole('button', { name: /Tasks/ }));
    expect(screen.getByText('Build APK')).toBeInTheDocument();
    expect(screen.getByText('Write README')).toBeInTheDocument();
    expect(screen.queryByText('Pending approvals')).not.toBeInTheDocument();
    await userEvent.click(within(tabs).getByRole('button', { name: 'Conversations' }));
    expect(screen.getByText('Plan Expo docs')).toBeInTheDocument();
    await userEvent.click(within(tabs).getByRole('button', { name: 'Activity' }));
    expect(screen.getByText('Backup finished')).toBeInTheDocument();
    await userEvent.click(within(tabs).getByRole('button', { name: 'Overview' }));
    expect(await screen.findByText('Pending approvals')).toBeInTheDocument();
  });
});
