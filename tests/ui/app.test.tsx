// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { Approval, Message, ToolActivity } from '../../src/shared/types';
import { createBridge, now, task, type FakeBridge } from './fakeBridge';

let bridge: FakeBridge;
const initial = useApp.getState();

beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  useApp.setState({ ...initial, route: { name: 'chat', conversationId: null }, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [] }, true);
});
afterEach(() => cleanup());

async function renderApp(b: FakeBridge = createBridge()) {
  bridge = b;
  bridge.install();
  render(<App />);
  await screen.findByTestId('friday-status');
}

const callsTo = (channel: string) => bridge.calls.filter((c) => c.channel === channel);

describe('navigation', () => {
  it('opens the latest conversation and moves between screens', async () => {
    await renderApp();
    expect(await screen.findByRole('heading', { name: 'Gradle issue' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    await userEvent.click(within(nav).getByRole('button', { name: 'Dashboard' }));
    expect(await screen.findByTestId('command-center')).toBeInTheDocument();
    expect(screen.getByTestId('core-Memory')).toHaveTextContent('7 stored');
    await userEvent.click(within(nav).getByRole('button', { name: 'Settings' }));
    expect(await screen.findByText('Anthropic API credentials')).toBeInTheDocument();
    await userEvent.click(within(nav).getByRole('button', { name: 'Tasks' }));
    expect(await screen.findByText('Fix the build')).toBeInTheDocument();
  });

  it('starts on the dashboard and explains configuration when no API key is set', async () => {
    await renderApp(createBridge({ configured: false }));
    expect(await screen.findByText('Connect FRIDAY to Claude')).toBeInTheDocument();
    expect(screen.getByTestId('friday-status')).toHaveTextContent('API key not configured');
  });
});

describe('chat interaction and streaming', () => {
  it('sends a message, shows live phases, text, tools and approvals, then the final message', async () => {
    await renderApp();
    const input = await screen.findByLabelText('Message FRIDAY');
    await userEvent.type(input, 'Why is the build failing?{Enter}');
    await waitFor(() => expect(callsTo('chat:send')).toHaveLength(1));
    expect(callsTo('chat:send')[0]!.req).toMatchObject({ conversationId: 'c1', text: 'Why is the build failing?' });

    act(() => bridge.emit({ type: 'phase', runId: 'run1', conversationId: 'c1', phase: 'calling_model' }));
    expect(await screen.findByTestId('phase-indicator')).toHaveTextContent('Calling Claude');

    act(() => bridge.emit({ type: 'text_delta', runId: 'run1', conversationId: 'c1', text: 'Let me run the **build**.' }));
    expect(await screen.findByText('build')).toBeInTheDocument();

    const activity: ToolActivity = { id: 'te1', tool: 'run_command', summary: '$ ./gradlew assembleDebug', status: 'running', risk: 'execute', startedAt: now() };
    act(() => {
      bridge.emit({ type: 'tool_started', runId: 'run1', conversationId: 'c1', activity });
      bridge.emit({ type: 'phase', runId: 'run1', conversationId: 'c1', phase: 'running_tool', detail: 'run_command' });
      bridge.emit({ type: 'task_updated', runId: 'run1', conversationId: 'c1', task: task() });
    });
    expect(await screen.findByText('$ ./gradlew assembleDebug')).toBeInTheDocument();
    expect(screen.getByTestId('phase-indicator')).toHaveTextContent('Running tool');
    expect(screen.getByTestId('task-progress')).toHaveTextContent('50%');

    const approval: Approval = { id: 'ap1', taskId: 't1', conversationId: 'c1', tool: 'run_command', summary: '$ pod install', reason: 'Elevated-risk command requires approval', risk: 'high', input: {}, status: 'pending', createdAt: now(), resolvedAt: null };
    act(() => {
      bridge.emit({ type: 'approval_requested', runId: 'run1', conversationId: 'c1', approval });
      bridge.emit({ type: 'phase', runId: 'run1', conversationId: 'c1', phase: 'waiting_approval', detail: '$ pod install' });
    });
    const card = await screen.findByTestId('approval-card');
    expect(card).toHaveTextContent('$ pod install');
    expect(screen.getByTestId('phase-indicator')).toHaveTextContent('Waiting for your approval');
    await userEvent.click(within(card).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(callsTo('approval:resolve')[0]!.req).toEqual({ id: 'ap1', approved: true }));
    await waitFor(() => expect(screen.queryByTestId('approval-card')).not.toBeInTheDocument());

    // A command that can be remembered offers "Always allow".
    expect(within(card).queryByRole('button', { name: 'Always allow' })).toBeNull();
    const lint: Approval = { ...approval, id: 'ap2', summary: '$ php -l api/_lib.php', input: { alwaysAllow: 'php -l …', alwaysAllowFolder: '/Users/me/stocks' } };
    act(() => bridge.emit({ type: 'approval_requested', runId: 'run1', conversationId: 'c1', approval: lint }));
    const card2 = await screen.findByTestId('approval-card');
    expect(screen.getByTestId('always-allow-hint')).toHaveTextContent('php -l … in ~/stocks');
    await userEvent.click(within(card2).getByRole('button', { name: 'Always allow' }));
    await waitFor(() => expect(callsTo('approval:resolve')[1]!.req).toEqual({ id: 'ap2', approved: true, always: true }));
    await waitFor(() => expect(screen.queryByTestId('approval-card')).not.toBeInTheDocument());

    const final: Message = { id: 'm2', conversationId: 'c1', role: 'assistant', text: 'The build now passes.', createdAt: now(), taskId: 't1', status: 'complete', tools: [{ ...activity, status: 'succeeded' }] };
    bridge.handlers['chat:getMessages'] = () => [{ id: 'm1', conversationId: 'c1', role: 'user', text: 'Why is the build failing?', createdAt: now(), taskId: null, status: 'complete' }, final];
    act(() => {
      bridge.emit({ type: 'message_saved', runId: 'run1', conversationId: 'c1', message: final });
      bridge.emit({ type: 'run_finished', runId: 'run1', conversationId: 'c1', status: 'complete' });
    });
    expect(await screen.findByText('The build now passes.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('live-run')).not.toBeInTheDocument());
    expect(screen.getByText('1 tool call')).toBeInTheDocument();
  });

  it('stops a running generation', async () => {
    await renderApp();
    await userEvent.type(await screen.findByLabelText('Message FRIDAY'), 'Long task{Enter}');
    act(() => bridge.emit({ type: 'phase', runId: 'run1', conversationId: 'c1', phase: 'running_tool' }));
    await userEvent.click(await screen.findByLabelText('Stop generation'));
    expect(callsTo('chat:stop').at(-1)!.req).toEqual({ runId: 'run1' });
    // The sidebar's global stop button stops everything.
    await userEvent.click(screen.getByLabelText('Stop all tasks'));
    expect(callsTo('chat:stop').at(-1)!.req).toEqual({ runId: undefined });
  });

  it('displays run errors with the suggested action and retries', async () => {
    await renderApp();
    await userEvent.type(await screen.findByLabelText('Message FRIDAY'), 'hello{Enter}');
    act(() => bridge.emit({ type: 'run_finished', runId: 'run1', conversationId: 'c1', status: 'error', error: { category: 'rate_limit', message: 'Rate limited by the Anthropic API.', retryable: true, suggestedAction: 'Wait a moment and retry.' } }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Rate limited by the Anthropic API.');
    expect(alert).toHaveTextContent('Wait a moment and retry.');
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(callsTo('chat:retry')).toHaveLength(1);
  });

  it('shows a send error without losing the typed message context', async () => {
    const b = createBridge();
    b.handlers['chat:send'] = () => {
      throw new Error('FRIDAY is already working in this conversation.');
    };
    await renderApp(b);
    await userEvent.type(await screen.findByLabelText('Message FRIDAY'), 'again{Enter}');
    expect(await screen.findByText('FRIDAY is already working in this conversation.')).toBeInTheDocument();
    expect(screen.getByLabelText('Message FRIDAY')).toHaveValue('again');
  });
});

describe('settings', () => {
  it('persists changes through the settings channel and applies appearance', async () => {
    await renderApp();
    useApp.getState().navigate({ name: 'settings', section: 'ai' });
    const effort = await screen.findByDisplayValue('high');
    await userEvent.selectOptions(effort, 'max');
    await waitFor(() => expect(callsTo('settings:update').at(-1)!.req).toEqual({ ai: { effort: 'max' } }));
    expect(useApp.getState().settings!.ai.effort).toBe('max');

    await userEvent.click(screen.getByRole('switch', { name: /Web research/ }));
    await waitFor(() => expect(callsTo('settings:update').at(-1)!.req).toEqual({ ai: { webResearch: true } }));

    act(() => useApp.getState().navigate({ name: 'settings', section: 'appearance' }));
    await userEvent.selectOptions(await screen.findByDisplayValue('Dark'), 'light');
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
  });
});

describe('provider choice', () => {
  it('switches to the Claude subscription via Claude Code and shows its status', async () => {
    await renderApp();
    act(() => useApp.getState().navigate({ name: 'settings', section: 'ai' }));
    expect(await screen.findByText('Anthropic API credentials')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: /^Claude subscription/ }));
    await waitFor(() => expect(callsTo('settings:update').at(-1)!.req).toEqual({ ai: { provider: 'claude-code' } }));
    expect(await screen.findByText('Signed in as me@example.com (claude.ai).')).toBeInTheDocument();
    expect(screen.getByText('/opt/homebrew/bin/claude')).toBeInTheDocument();
    expect(screen.queryByText('Anthropic API credentials')).not.toBeInTheDocument();
    expect(screen.getByTestId('friday-status')).not.toHaveTextContent('API key');
    await userEvent.selectOptions(screen.getByDisplayValue('Account default'), 'sonnet');
    await waitFor(() => expect(callsTo('settings:update').at(-1)!.req).toEqual({ ai: { claudeCodeModel: 'sonnet' } }));
  });
});

describe('tasks', () => {
  it('shows task status and cancels a running task', async () => {
    await renderApp();
    act(() => useApp.getState().navigate({ name: 'tasks', taskId: 't1' }));
    expect(await screen.findAllByText('Running')).not.toHaveLength(0);
    expect(screen.getAllByText('Completed').length).toBeGreaterThan(0);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel task' }));
    expect(callsTo('tasks:cancel')[0]!.req).toEqual({ id: 't1' });
  });
});
