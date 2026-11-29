// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { ConnectorStatus } from '../../src/shared/connectors';
import { createBridge, type FakeBridge } from './fakeBridge';

let bridge: FakeBridge;
const initial = useApp.getState();
beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  useApp.setState({ ...initial, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [] }, true);
});
afterEach(() => cleanup());

const jira = (enabled: boolean): ConnectorStatus => ({
  server: { id: 'claude-code-user:jira', name: 'jira', origin: 'claude-code-user', transport: 'stdio', display: 'node', envKeys: ['JIRA_API_TOKEN', 'JIRA_URL'], headerKeys: [], folder: null, requires: 'any' },
  enabled,
  state: enabled ? 'connected' : 'off',
  error: null,
  tools: enabled
    ? [
        { name: 'mcp_jira__search_issues', remoteName: 'search_issues', description: 'Search Jira issues', access: 'read' },
        { name: 'mcp_jira__create_issue', remoteName: 'create_issue', description: 'Create an issue', access: 'write' },
      ]
    : [],
});
const atlassian: ConnectorStatus = {
  server: { id: 'claude.ai:claude.ai Atlassian', name: 'claude.ai Atlassian', origin: 'claude.ai', transport: 'claude.ai', display: 'claude.ai', envKeys: [], headerKeys: [], folder: null, requires: 'claude-code' },
  enabled: true,
  state: 'claude-code',
  error: null,
  tools: [],
};

describe('Settings → Connectors', () => {
  it('lists connectors with where they come from, never secret values, and toggles them', async () => {
    bridge = createBridge();
    const calls: unknown[] = [];
    let on = false;
    Object.assign(bridge.handlers, {
      'connectors:list': (req: unknown) => (calls.push(['list', req]), [jira(on), atlassian]),
      'connectors:setEnabled': (req: { enabled: boolean }) => (calls.push(['set', req]), (on = req.enabled), [jira(on), atlassian]),
    });
    bridge.install();
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'settings', section: 'connectors' }));
    const list = await screen.findByTestId('connectors');
    expect(list).toHaveTextContent('Claude Code (all folders)');
    expect(list).toHaveTextContent('uses JIRA_API_TOKEN, JIRA_URL (values never shown)');
    // claude.ai connectors only work through Claude Code; the default provider here is the API key.
    expect(list).toHaveTextContent('via Claude Code');
    expect(list).toHaveTextContent('Works only when the AI provider is Claude Code');

    await userEvent.click(within(list).getByRole('switch', { name: 'Use jira' }));
    await waitFor(() => expect(calls).toContainEqual(['set', { id: 'claude-code-user:jira', enabled: true }]));
    await userEvent.click(await within(list).findByText('2 tools — 1 read freely, 1 ask first'));
    const tools = screen.getByTestId('connector-tools');
    expect(tools).toHaveTextContent('read');
    expect(tools).toHaveTextContent('write · asks');

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(calls).toContainEqual(['list', { refresh: true }]));
  });
});
