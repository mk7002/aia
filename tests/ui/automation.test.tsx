// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { DailyReport, DailySettings } from '../../src/shared/daily';
import type { Shortcut, ShortcutDraft } from '../../src/shared/shortcuts';
import { dateKey } from '../../src/shared/challenges';
import { createBridge, now } from './fakeBridge';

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
      dailyTick: 0,
      shortcutRuns: {},
    },
    true,
  );
});
afterEach(() => cleanup());

const facts = {
  since: '',
  until: '',
  periodLabel: 'yesterday',
  commits: [{ project: '365Days', hash: 'abc', subject: 'Fix login' }],
  tasksDone: [],
  tasksFailed: [],
  shortcutRuns: [],
  conversations: [],
  claudeCode: [],
  challenges: [],
  repos: [],
  plannedFirst: null,
};

describe('daily standup and wrap-up screen', () => {
  it('writes, shows, copies and answers; schedules can change; shows on the dashboard', async () => {
    const b = createBridge();
    let settings: DailySettings = {
      standup: { enabled: true, time: '09:00', days: [1, 2, 3, 4, 5] },
      wrapup: { enabled: true, time: '18:00', days: [1, 2, 3, 4, 5] },
    };
    let reports: DailyReport[] = [];
    const mk = (kind: DailyReport['kind'], content: string): DailyReport => ({
      id: `${kind}1`,
      kind,
      day: dateKey(new Date()),
      content,
      facts,
      ai: true,
      tomorrow: null,
      createdAt: now(),
    });
    const copied: string[] = [];
    // FRIDAY copies through the main process (the browser clipboard is blocked in the app).
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async () => Promise.reject(new Error('Write permission denied.')) },
      configurable: true,
    });
    Object.assign(b.handlers, {
      'app:copy': ({ text }: { text: string }) => void copied.push(text),
      'daily:get': () => ({ settings, reports }),
      'daily:generate': ({ kind }: { kind: DailyReport['kind'] }) => {
        const r =
          kind === 'standup'
            ? mk(
                'standup',
                '**Yesterday**\n- Fixed the login crash\n\n**Today**\n- Ship it\n\n**Blockers**\n- None',
              )
            : mk(
                'wrapup',
                '**Done today**\n- Shipped\n\n**Still open**\n- 2 commits not pushed\n\n**Tomorrow**\n- Push',
              );
        reports = [r, ...reports.filter((x) => x.kind !== kind)];
        return r;
      },
      'daily:settings': (p: Partial<DailySettings>) =>
        (settings = {
          standup: { ...settings.standup, ...p.standup },
          wrapup: { ...settings.wrapup, ...p.wrapup },
        }),
      'daily:answer': ({ id, text }: { id: string; text: string }) => {
        reports = reports.map((r) => (r.id === id ? { ...r, tomorrow: text } : r));
        return reports.find((r) => r.id === id);
      },
    });
    b.install();
    render(<App />);
    await screen.findByTestId('friday-status');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    await userEvent.click(within(nav).getByRole('button', { name: 'Daily' }));

    const standup = await screen.findByTestId('daily-standup');
    expect(standup).toHaveTextContent(/Written each morning/);
    const card = standup.closest('section')!;
    await userEvent.click(within(card).getByRole('button', { name: 'Write now' }));
    expect(
      await within(screen.getByTestId('daily-standup')).findByText('Fixed the login crash'),
    ).toBeInTheDocument();
    await userEvent.click(
      within(screen.getByTestId('daily-standup').closest('section')!).getByRole('button', { name: 'Copy' }),
    );
    expect(copied[0]).toContain('**Yesterday**');

    await userEvent.click(
      within(screen.getByTestId('daily-wrapup').closest('section')!).getByRole('button', {
        name: 'Write now',
      }),
    );
    const answer = await within(screen.getByTestId('daily-wrapup')).findByLabelText('What’s first tomorrow?');
    await userEvent.type(answer, 'Push the login fix');
    await userEvent.click(within(screen.getByTestId('daily-wrapup')).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(b.calls.find((c) => c.channel === 'daily:answer')?.req).toEqual({
        id: 'wrapup1',
        text: 'Push the login fix',
      }),
    );

    const sched = screen.getByTestId('schedule-wrapup');
    await userEvent.click(within(sched).getByRole('button', { name: 'Saturday' }));
    await waitFor(() =>
      expect(b.calls.filter((c) => c.channel === 'daily:settings').at(-1)?.req).toEqual({
        wrapup: { days: [1, 2, 3, 4, 5, 6] },
      }),
    );
    await userEvent.click(within(screen.getByTestId('schedule-standup')).getByRole('switch'));
    await waitFor(() =>
      expect(b.calls.filter((c) => c.channel === 'daily:settings').at(-1)?.req).toEqual({
        standup: { enabled: false },
      }),
    );

    const history = screen.getByRole('list', { name: 'Past reports' });
    expect(within(history).getAllByRole('button')).toHaveLength(2);

    act(() => useApp.getState().navigate({ name: 'dashboard' }));
    expect(await screen.findByTestId('daily-dashboard')).toBeInTheDocument();
  });
});

describe('shortcut triggers in the editor', () => {
  it('adds a schedule trigger, saves it, shows it in review and on the tile, and pauses automations', async () => {
    const b = createBridge();
    let items: Shortcut[] = [];
    let paused = false;
    Object.assign(b.handlers, {
      'shortcuts:list': () => items,
      'shortcuts:runs': () => [],
      'shortcuts:folders': () => [],
      'skills:list': () => [],
      'shortcuts:automations': (r?: { paused?: boolean }) => ((paused = r?.paused ?? paused), { paused }),
      'shortcuts:save': ({ shortcut: d }: { shortcut: ShortcutDraft }) => {
        const s = {
          ...d,
          id: 'a1',
          trusted: false,
          createdAt: now(),
          updatedAt: now(),
          lastRunAt: null,
          lastStatus: null,
        } as Shortcut;
        items = [s];
        return s;
      },
    });
    b.install();
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'shortcuts' }));
    await userEvent.click((await screen.findAllByRole('button', { name: /New shortcut/ }))[0]!);
    await userEvent.click(screen.getByRole('menuitem', { name: /Blank shortcut/ }));
    const editor = screen.getByRole('dialog', { name: 'New shortcut' });
    await userEvent.type(within(editor).getByLabelText('Shortcut name'), 'Morning review');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add trigger' }));
    await userEvent.click(within(editor).getByRole('menuitem', { name: /At a time/ }));
    const row = within(editor).getByTestId('trigger-schedule');
    expect(row).toHaveTextContent('Weekdays at 09:00');
    await userEvent.click(within(row).getByRole('button', { name: 'Saturday' }));
    expect(row).toHaveTextContent('Mon, Tue, Wed, Thu, Fri, Sat at 09:00');
    await userEvent.click(within(editor).getByRole('button', { name: 'Save shortcut' }));
    await waitFor(() => expect(b.calls.find((c) => c.channel === 'shortcuts:save')).toBeTruthy());
    const saved = (b.calls.find((c) => c.channel === 'shortcuts:save')!.req as { shortcut: ShortcutDraft })
      .shortcut;
    expect(saved.triggers).toEqual([
      { id: 't1', type: 'schedule', enabled: true, time: '09:00', days: [1, 2, 3, 4, 5, 6] },
    ]);

    const tile = await screen.findByTestId('shortcut-Morning review');
    expect(within(tile).getByTestId('auto-badge')).toBeInTheDocument();
    await userEvent.click(within(tile).getByRole('button', { name: 'Run Morning review' }));
    expect(
      within(screen.getByRole('dialog', { name: /Review/ })).getByTestId('review-triggers'),
    ).toHaveTextContent('Mon, Tue, Wed, Thu, Fri, Sat at 09:00');
    await userEvent.keyboard('{Escape}');

    const sw = await screen.findByRole('switch', { name: 'Automations' });
    expect(sw).toHaveTextContent('Automations on');
    await userEvent.click(sw);
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Automations' })).toHaveTextContent('Automations paused'),
    );
  });
});
