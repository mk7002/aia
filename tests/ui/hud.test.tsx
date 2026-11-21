// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import { fuzzyScore } from '../../src/renderer/src/components/CommandPalette';
import { createBridge, now, task, type FakeBridge } from './fakeBridge';

let bridge: FakeBridge;
const initial = useApp.getState();

beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  sessionStorage.clear();
  useApp.setState({ ...initial, route: { name: 'chat', conversationId: null }, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [], speaking: false, paletteOpen: false }, true);
});
afterEach(() => cleanup());

async function renderApp(opts: { boot?: boolean } = {}) {
  bridge = createBridge();
  if (!opts.boot) {
    const base = bridge.handlers['settings:get']!;
    bridge.handlers['settings:get'] = () => {
      const s = base(undefined) as { experience: { bootSequence: boolean } };
      s.experience.bootSequence = false;
      return s;
    };
  }
  bridge.install();
  render(<App />);
  await screen.findByTestId('friday-status');
}
const calls = (c: string) => bridge.calls.filter((x) => x.channel === c);
const orbState = () => document.querySelector('[data-orb-state]')!.getAttribute('data-orb-state');

describe('boot sequence', () => {
  it('reports the chip, memory, skills and link, and can be skipped', async () => {
    await renderApp({ boot: true });
    const boot = await screen.findByTestId('boot-sequence');
    expect(boot).toHaveTextContent('FRIDAY');
    await waitFor(() => expect(boot).toHaveTextContent('Neural link … Anthropic API'), { timeout: 4000 });
    await userEvent.click(boot);
    await waitFor(() => expect(screen.queryByTestId('boot-sequence')).not.toBeInTheDocument());
    expect(sessionStorage.getItem('friday.boot.chip1')).toBe('1');
  });
});

describe('command palette', () => {
  it('scores fuzzy matches sensibly', () => {
    expect(fuzzyScore('rout', 'Routines & reminders')).toBeGreaterThan(fuzzyScore('rout', 'Projects'));
    expect(fuzzyScore('xyz', 'Tasks')).toBe(-1);
    expect(fuzzyScore('tkn', 'Token usage')).toBeGreaterThan(0);
  });

  it('opens with ⌘K, filters, and navigates with the keyboard', async () => {
    await renderApp();
    await userEvent.keyboard('{Meta>}k{/Meta}');
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    await userEvent.type(within(dialog).getByLabelText('Command'), 'routin');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(useApp.getState().route).toEqual({ name: 'routines' }));
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();
  });

  it('loads another memory chip from the palette', async () => {
    await renderApp();
    act(() => useApp.getState().setPaletteOpen(true));
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    await userEvent.type(within(dialog).getByLabelText('Command'), 'jarvis');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Load JARVIS/ }));
    await waitFor(() => expect(calls('chips:load')[0]!.req).toEqual({ path: '/c/jarvis' }));
  });

  it('asks the assistant directly when the query is a question', async () => {
    await renderApp();
    act(() => useApp.getState().setPaletteOpen(true));
    const dialog = await screen.findByRole('dialog', { name: 'Command palette' });
    await userEvent.type(within(dialog).getByLabelText('Command'), 'why is the gradle build slow?');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(calls('chat:send').at(-1)!.req).toMatchObject({ text: 'why is the gradle build slow?' }));
  });
});

describe('arc reactor core', () => {
  it('reflects thinking, working, waiting, speaking and offline states', async () => {
    await renderApp();
    expect(orbState()).toBe('idle');
    act(() => bridge.emit({ type: 'phase', runId: 'r', conversationId: 'c1', phase: 'calling_model' }));
    expect(orbState()).toBe('thinking');
    act(() => bridge.emit({ type: 'phase', runId: 'r', conversationId: 'c1', phase: 'running_tool' }));
    expect(orbState()).toBe('working');
    act(() => bridge.emit({ type: 'approval_requested', runId: 'r', conversationId: 'c1', approval: { id: 'a', taskId: 't', conversationId: 'c1', tool: 'run_command', summary: 'x', reason: 'r', risk: 'high', input: {}, status: 'pending', createdAt: now(), resolvedAt: null } }));
    expect(orbState()).toBe('waiting');
    act(() => {
      bridge.emit({ type: 'approval_resolved', runId: 'r', conversationId: 'c1', approval: { id: 'a', taskId: 't', conversationId: 'c1', tool: 'run_command', summary: 'x', reason: 'r', risk: 'high', input: {}, status: 'approved', createdAt: now(), resolvedAt: now() } });
      bridge.emit({ type: 'run_finished', runId: 'r', conversationId: 'c1', status: 'complete' });
      bridge.emit({ type: 'voice', speaking: true });
    });
    expect(orbState()).toBe('speaking');
    act(() => bridge.emit({ type: 'voice', speaking: false }));
    expect(orbState()).toBe('idle');
    void task;
  });
});

describe('dashboard hero', () => {
  it('shows the greeting, briefing and live vitals', async () => {
    await renderApp();
    act(() => useApp.getState().navigate({ name: 'dashboard' }));
    expect(await screen.findByTestId('greeting')).toHaveTextContent('Good evening, boss.');
    expect(await screen.findByText('Automatic backups are off')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('img', { name: 'CPU 37%' })).toBeInTheDocument());
    expect(screen.getByRole('img', { name: 'Memory 50%' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Battery 81%' })).toBeInTheDocument();
  });
});

describe('routines and experience settings', () => {
  it('creates a reminder from the Routines screen', async () => {
    await renderApp();
    act(() => useApp.getState().navigate({ name: 'routines' }));
    await userEvent.click(await screen.findByRole('button', { name: 'New' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByPlaceholderText('Push the release branch'), 'Call the iOS team');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Schedule' }));
    await waitFor(() => expect(calls('routines:create')[0]!.req).toMatchObject({ kind: 'reminder', title: 'Call the iOS team', repeat: 'none' }));
    expect(await screen.findByText('Call the iOS team')).toBeInTheDocument();
  });

  it('saves voice, motion and shortcut preferences', async () => {
    await renderApp();
    act(() => useApp.getState().navigate({ name: 'settings', section: 'experience' }));
    await userEvent.click(await screen.findByRole('switch', { name: /speaks replies/ }));
    await waitFor(() => expect(calls('settings:update').at(-1)!.req).toEqual({ experience: { voice: { enabled: true } } }));
    await userEvent.click(screen.getByRole('radio', { name: /Reduced/ }));
    await waitFor(() => expect(document.documentElement.dataset.motion).toBe('reduced'));
    await userEvent.click(screen.getByRole('radio', { name: '⌘ ⇧ Space' }));
    await waitFor(() => expect(calls('settings:update').at(-1)!.req).toEqual({ experience: { quickAskShortcut: 'CommandOrControl+Shift+Space' } }));
    await userEvent.click(screen.getByRole('button', { name: 'Test voice' }));
    expect(calls('voice:speak')).toHaveLength(1);
  });
});
