// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import { createBridge, now } from './fakeBridge';

const initial = useApp.getState();
beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  useApp.setState({ ...initial, route: { name: 'chat', conversationId: null }, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [] }, true);
});
afterEach(() => cleanup());

describe('Claude activity', () => {
  it('shows working instances and plan headroom in the sidebar, live jobs and details in Usage', async () => {
    const b = createBridge();
    b.handlers['usage:summary'] = () => {
      const z = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0 };
      return { since: null, today: z, last7Days: z, last30Days: z, allTime: z, daily: [], byModel: [], byConversation: [] };
    };
    const baseActivity = b.handlers['claude:activity']!;
    let jobs: unknown[] = [];
    b.handlers['claude:activity'] = async (r) => ({ ...((await baseActivity(r)) as object), jobs });
    b.install();
    render(<App />);
    const pulse = await screen.findByTestId('claude-pulse');
    await waitFor(() => expect(pulse).toHaveTextContent('Claude × 1 working'));
    expect(within(pulse).getByTestId('pulse-background')).toHaveTextContent('2 background tasks running');
    expect(within(pulse).getByTestId('limit-Session')).toHaveTextContent('8% left');
    expect(within(pulse).getByTestId('limit-Week')).toHaveTextContent('69% left');

    // A FRIDAY job starts: count goes up immediately (event-driven).
    const job = { id: 'j1', kind: 'memory' as const, title: 'Proposing memories from 5 imported chats', detail: null, conversationId: null, startedAt: now() };
    jobs = [job];
    act(() => b.emit({ type: 'claude_jobs', jobs: [job] }));
    expect(pulse).toHaveTextContent('Claude × 2 working');

    await userEvent.click(pulse);
    const panel = await screen.findByTestId('claude-now');
    expect(within(panel).getByText('Proposing memories from 5 imported chats')).toBeInTheDocument();
    expect(within(screen.getByTestId('claude-sessions')).getByText('friday')).toBeInTheDocument();
    expect(within(screen.getByTestId('claude-sessions')).getByText('VS Code')).toBeInTheDocument();
    // Background tasks are listed under their session (auto-expanded while some are running).
    const tasks = within(screen.getByTestId('session-4242')).getAllByTestId('bg-task');
    expect(tasks.map((t) => t.textContent)).toEqual([
      expect.stringMatching(/Run the test suite in the background.*last output 3s ago · 20 KB.*running/),
      expect.stringMatching(/Research Compose APIs · web-fetch agent.*running/),
      expect.stringMatching(/Build release APK.*completed \(exit code 0\).*done/),
    ]);
    expect(within(panel).getAllByText('2 background')).toHaveLength(2); // panel header + session row
    await userEvent.click(within(screen.getByTestId('session-4242')).getByRole('button'));
    expect(within(screen.getByTestId('session-4242')).queryAllByTestId('bg-task')).toHaveLength(0);
    expect(within(panel).getByRole('img', { name: 'Session: 8% left' })).toBeInTheDocument();
    expect(within(panel).getByTestId('ring-Session')).toHaveTextContent(/resets in 1h 30m|resets in 1h 29m/);
    expect(within(panel).getByRole('img', { name: 'This week: 69% left' })).toBeInTheDocument();

    // New limits arrive from a Claude Code run.
    act(() => b.emit({ type: 'claude_limits', limits: { observedAt: now(), status: 'rejected', limitingWindow: 'five_hour', session: { usedPercent: 100, resetsAt: null, status: 'rejected' }, weekly: { usedPercent: 40, resetsAt: null, status: 'allowed' }, other: [], extraUsage: 'disabled' } }));
    expect(await within(panel).findByText(/Limit reached/)).toBeInTheDocument();
    expect(within(pulse).getByTestId('limit-Session')).toHaveTextContent('0% left');

    await userEvent.click(within(panel).getByRole('button', { name: /Check now/ }));
    expect(b.calls.some((c) => c.channel === 'claude:checkLimits')).toBe(true);
  });
});
