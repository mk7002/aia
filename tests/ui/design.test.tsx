// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import { groupByRecency } from '../../src/renderer/src/components/Sidebar';
import { monotonePath } from '../../src/renderer/src/components/charts';
import { periodStats } from '../../src/renderer/src/screens/UsageScreen';
import type { Conversation, TokenTotals } from '../../src/shared/types';
import { createBridge } from './fakeBridge';

const initial = useApp.getState();
beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  useApp.setState({ ...initial, route: { name: 'chat', conversationId: null }, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [] }, true);
});
afterEach(() => cleanup());

const tt = (n: number): TokenTotals => ({ inputTokens: n, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: n ? 1 : 0 });

describe('design helpers', () => {
  it('groups conversations by recency', () => {
    const now = new Date('2026-11-21T15:00:00');
    const c = (id: string, at: string) => ({ id, title: id, updatedAt: new Date(at).toISOString() }) as Conversation;
    const g = groupByRecency([c('a', '2026-11-21T09:00:00'), c('b', '2026-11-20T23:00:00'), c('c', '2026-11-16T10:00:00'), c('d', '2026-10-01T10:00:00')], now);
    expect(g.map((x) => [x.label, x.items.map((i) => i.id)])).toEqual([
      ['Today', ['a']],
      ['Yesterday', ['b']],
      ['Previous 7 days', ['c']],
      ['Older', ['d']],
    ]);
  });

  it('compares today with yesterday and the last 7 days with the 7 before', () => {
    const daily = Array.from({ length: 14 }, (_, i) => ({ ...tt(i < 7 ? 10 : 20), date: `d${i}` }));
    daily[12] = { ...tt(50), date: 'd12' };
    daily[13] = { ...tt(80), date: 'd13' };
    expect(periodStats(daily)).toEqual({ today: 80, yesterday: 50, last7: 20 * 5 + 50 + 80, prev7: 70 });
  });

  it('draws smooth curves that never overshoot the data range', () => {
    const pts: Array<[number, number]> = [[0, 100], [10, 0], [20, 0], [30, 100], [40, 90]];
    const d = monotonePath(pts);
    const ys = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => Number(m[2]));
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...ys)).toBeLessThanOrEqual(100);
    expect(monotonePath([])).toBe('');
  });
});

describe('dashboard and sidebar', () => {
  it('shows token usage with a trend chart and Claude live on the dashboard', async () => {
    const b = createBridge();
    b.handlers['usage:summary'] = () => {
      const daily = Array.from({ length: 14 }, (_, i) => ({ ...tt(1000 * (i + 1)), date: `2026-11-${String(8 + i).padStart(2, '0')}` }));
      return { since: null, today: tt(14000), last7Days: tt(77000), last30Days: tt(105000), allTime: tt(105000), daily, byModel: [], byConversation: [] };
    };
    b.install();
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'dashboard' }));
    const widget = await screen.findByTestId('usage-widget');
    expect(widget).toHaveTextContent(/Token usage14ktokens today/);
    expect(widget).toHaveTextContent(/8%\s*vs yesterday/);
    expect(within(widget).getByRole('img', { name: 'Tokens per day for the last 14 days' })).toBeInTheDocument();
    const claude = screen.getByTestId('claude-widget');
    expect(within(claude).getByRole('img', { name: 'Session: 8% left' })).toBeInTheDocument();
    expect(claude).toHaveTextContent('2Background');
  });

  it('groups navigation into sections and keeps every destination reachable', async () => {
    createBridge().install();
    render(<App />);
    await screen.findByTestId('friday-status');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    for (const s of ['Overview', 'Workspace', 'Intelligence', 'System']) expect(within(nav).getByText(s)).toBeInTheDocument();
    await userEvent.click(within(nav).getByRole('button', { name: 'Usage' }));
    expect(within(nav).getByRole('button', { name: 'Usage' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Today')).toBeInTheDocument(); // conversation group heading
  });
});

describe('chat model picker', () => {
  it('shows the default, lists the models, and saves a per-conversation choice', async () => {
    const b = createBridge();
    let model: string | null = null;
    b.handlers['chat:setModel'] = (req) => {
      model = (req as { model: string | null }).model ? `anthropic:${(req as { model: string }).model}` : null;
      return { id: 'c1', title: 'Gradle issue', projectId: null, model, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messageCount: 2 };
    };
    b.install();
    render(<App />);
    const picker = await screen.findByRole('button', { name: 'Model: Claude Opus 5.5' });
    await userEvent.click(picker);
    const menu = screen.getByRole('menu', { name: 'Model' });
    expect(within(menu).getByRole('menuitemradio', { name: /Default · Claude Opus 5.5/ })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: /Claude Sonnet 5.5/ }));
    expect(b.calls.find((c) => c.channel === 'chat:setModel')?.req).toEqual({ id: 'c1', model: 'claude-sonnet-5-5' });
    expect(await screen.findByRole('button', { name: 'Model: Claude Sonnet 5.5' })).toBeInTheDocument();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe('chat skill picker', () => {
  const sk = (id: string, name: string, enabled = true) => ({ id, name, description: `${name} description`, whenToUse: '', tools: [], permissions: [], enabled, builtIn: true, requiresReview: !enabled, path: '', updatedAt: '', lastRunAt: null, runCount: 0, failureCount: 0 });

  it('multi-selects skills from the menu or with "/", shows chips, and sends them with the message', async () => {
    const b = createBridge();
    b.handlers['skills:list'] = () => [sk('correct-grammar', 'Correct Grammar'), sk('translate-text', 'Translate'), sk('deploy', 'Deploy Staging', false)];
    // Like the real backend: a sent message is stored with the skill names.
    const sent: unknown[] = [];
    b.handlers['chat:send'] = (req) => {
      const r = req as { conversationId: string; text: string; skillIds?: string[] };
      const names: Record<string, string> = { 'correct-grammar': 'Correct Grammar', 'translate-text': 'Translate' };
      sent.push({ id: `m${sent.length}`, conversationId: r.conversationId, role: 'user', text: r.text, createdAt: new Date().toISOString(), taskId: null, status: 'complete', skills: (r.skillIds ?? []).map((id) => ({ id, name: names[id] ?? id })) });
      return { runId: 'run1' };
    };
    b.handlers['chat:getMessages'] = () => sent;
    b.install();
    render(<App />);
    const input = await screen.findByLabelText('Message FRIDAY');
    await userEvent.click(screen.getByRole('button', { name: 'Add skills' }));
    const list = screen.getByRole('listbox', { name: 'Skills' });
    await userEvent.click(within(list).getByRole('option', { name: /Correct Grammar/ }));
    // Disabled skills are listed but can't be picked.
    await userEvent.click(within(list).getByRole('option', { name: /Deploy Staging/ }));
    expect(within(list).getByRole('option', { name: /Deploy Staging/ })).toHaveAttribute('aria-selected', 'false');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    // "/" in an empty box opens the picker; type to filter, Enter to select.
    await userEvent.click(input);
    await userEvent.keyboard('/');
    await userEvent.keyboard('trans');
    await userEvent.keyboard('{Enter}{Escape}');
    expect(screen.getByRole('button', { name: 'Skills: 2 selected' })).toBeInTheDocument();
    const chips = screen.getByTestId('selected-skills');
    expect(chips).toHaveTextContent('Correct Grammar');
    expect(chips).toHaveTextContent('Translate');
    expect(input).toHaveValue('');

    await userEvent.type(input, 'their going tomorow{Enter}');
    expect(b.calls.find((c) => c.channel === 'chat:send')?.req).toMatchObject({ text: 'their going tomorow', skillIds: ['correct-grammar', 'translate-text'] });
    expect(screen.queryByTestId('selected-skills')).not.toBeInTheDocument();
    expect(await screen.findByTestId('message-skills')).toHaveTextContent('Correct GrammarTranslate');
  });
});
