// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { EngineeringDetail, EngineeringSession } from '../../src/shared/engineering';
import { createBridge, now, task, type FakeBridge } from './fakeBridge';

let bridge: FakeBridge;
const initial = useApp.getState();
beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  useApp.setState({ ...initial, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [], engineering: {} }, true);
});
afterEach(() => cleanup());

const session = (over: Partial<EngineeringSession> = {}): EngineeringSession => ({
  id: 'e1',
  taskId: 't1',
  taskIds: ['t1'],
  conversationId: 'c1',
  projectId: null,
  title: 'Fix login crash',
  workflow: 'bug-fix',
  stage: 'verify',
  status: 'interrupted',
  stages: [
    { stage: 'understand', note: null, at: now() },
    { stage: 'workflow', note: 'empty password crashes', at: now() },
    { stage: 'verify', note: null, at: now() },
  ],
  agents: [{ id: 'a1', role: 'reviewer', brief: 'Review login.ts', files: [], status: 'done', summary: 'Looks good apart from one edge case.', error: null, batch: 'b1', parallel: true, toolCalls: 4, startedAt: now(), finishedAt: now() }],
  findings: [{ id: 'f1', source: 'reviewer', severity: 'high', title: 'Empty password not rejected', file: '/Users/me/app/src/login.ts', line: 12, detail: 'validate first' }],
  snapshots: [
    { path: '/Users/me/app/src/login.ts', existed: true, snapshotFile: '/data/1.orig', note: null, at: now(), restoredAt: null },
    { path: '/Users/me/app/CHANGELOG.md', existed: false, snapshotFile: null, note: null, at: now(), restoredAt: null },
  ],
  createdAt: now(),
  updatedAt: now(),
  finishedAt: null,
  ...over,
});

const detail = (s: EngineeringSession): EngineeringDetail => ({
  session: s,
  tasks: [{ ...task(), id: 't1', plan: [{ id: 'p1', title: 'Reproduce with a test', status: 'done' }, { id: 'p2', title: 'Fix validation', status: 'in_progress' }, { id: 'p3', title: 'Run tests', status: 'pending' }], finalReport: '## Execution report\n\n### Engineering\n\n✅ Verified: `npm test` (exit 0)' }],
  tools: [{ id: 'x1', taskId: 't1', conversationId: 'c1', tool: 'run_command', input: { program: 'npm', args: ['test'] }, output: '1 passed', status: 'succeeded', risk: 'execute', error: null, exitCode: 0, durationMs: 900, createdAt: now(), finishedAt: now() } as never],
  fileChanges: [{ id: 'fc1', taskId: 't1', path: '/Users/me/app/src/login.ts', kind: 'modified', detail: '+3 -1', createdAt: now() }],
  approvals: [],
  verification: [
    { executionId: 'x0', kind: 'test', command: 'npm test', exitCode: 1, status: 'failed', durationMs: 800, at: now() },
    { executionId: 'x1', kind: 'test', command: 'npm test', exitCode: 0, status: 'verified', durationMs: 900, at: now() },
  ],
});

async function open(s: EngineeringSession | null) {
  bridge = createBridge();
  const calls: Array<[string, unknown]> = [];
  bridge.handlers['engineering:list'] = () => (s ? [s] : []);
  bridge.handlers['engineering:get'] = () => detail(s!);
  bridge.handlers['engineering:resume'] = (req) => (calls.push(['resume', req]), { conversationId: 'c1', runId: 'r9' });
  bridge.handlers['engineering:rollback'] = (req) => (calls.push(['rollback', req]), { restored: ['/Users/me/app/src/login.ts'], removed: [{ path: '/Users/me/app/CHANGELOG.md', trashedTo: '/t/1' }], skipped: [] });
  bridge.install();
  render(<App />);
  await screen.findByTestId('friday-status');
  act(() => useApp.getState().navigate({ name: 'engineering' }));
  return calls;
}

describe('Engineering screen', () => {
  it('shows the session: pipeline, plan, agents, verification, findings, files and report', async () => {
    await open(session());
    const view = await screen.findByTestId('engineering-session');
    expect(within(view).getByRole('heading', { name: 'Fix login crash' })).toBeInTheDocument();
    expect(within(screen.getByTestId('pipeline')).getByText('Verify')).toHaveAttribute('aria-current', 'step');
    expect(within(screen.getByTestId('engineering-plan')).getByText('Run tests').parentElement).toHaveTextContent('Proposed');
    expect(within(screen.getByTestId('build-status')).getByText('Tests: verified')).toBeInTheDocument();
    expect(screen.getByTestId('engineering-verification')).toHaveTextContent('Failed · exit 1');
    expect(screen.getByTestId('engineering-verification')).toHaveTextContent('Verified · exit 0');
    expect(screen.getByTestId('engineering-findings')).toHaveTextContent('Empty password not rejected');
    expect(screen.getByTestId('engineering-findings')).toHaveTextContent('~/app/src/login.ts:12');
    expect(screen.getByTestId('engineering-agents')).toHaveTextContent('reviewer');
    expect(screen.getByTestId('engineering-agents')).toHaveTextContent('parallel');
    await userEvent.click(within(screen.getByTestId('engineering-agents')).getByRole('button', { expanded: false }));
    expect(screen.getByText('Looks good apart from one edge case.')).toBeInTheDocument();
    expect(screen.getByTestId('engineering-files')).toHaveTextContent('~/app/src/login.ts');
    expect(screen.getByTestId('engineering-report')).toHaveTextContent('Verified: npm test (exit 0)');
  });

  it('resumes from the checkpoint and rolls back after confirmation', async () => {
    const calls = await open(session());
    await userEvent.click(await screen.findByRole('button', { name: 'Resume from checkpoint' }));
    await waitFor(() => expect(calls).toContainEqual(['resume', { id: 'e1' }]));
    await waitFor(() => expect(useApp.getState().route).toEqual({ name: 'chat', conversationId: 'c1' }));

    act(() => useApp.getState().navigate({ name: 'engineering', sessionId: 'e1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Roll back 2 files' }));
    const dialog = screen.getByRole('dialog', { name: 'Roll back this session?' });
    expect(dialog).toHaveTextContent('restore ~/app/src/login.ts');
    expect(dialog).toHaveTextContent('remove ~/app/CHANGELOG.md');
    expect(calls.some((c) => c[0] === 'rollback')).toBe(false); // nothing happens before confirming
    await userEvent.click(within(dialog).getByRole('button', { name: 'Roll back' }));
    await waitFor(() => expect(calls).toContainEqual(['rollback', { id: 'e1' }]));
  });

  it('active sessions can be stopped, not resumed or rolled back; live updates appear', async () => {
    await open(session({ status: 'active', stage: 'implement' }));
    expect(await screen.findByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume from checkpoint' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Roll back/ })).toBeNull();
    act(() => bridge.emit({ type: 'engineering_updated', session: session({ id: 'e1', status: 'completed', stage: 'report', title: 'Fix login crash (done)' }) }));
    expect(await screen.findByText('Fix login crash (done)')).toBeInTheDocument();
  });

  it('explains every command when there are no sessions yet', async () => {
    await open(null);
    const ex = await screen.findByTestId('engineering-examples');
    for (const cmd of ['/friday-mode', '/friday-architect', '/friday-investigate', '/friday-swarm', '/friday-review', '/friday-verify', '/friday-refactor', '/friday-security', '/friday-blast-radius', '/friday-why', '/friday-reflect']) expect(ex).toHaveTextContent(cmd);
  });
});

describe('Engineering with the JARVIS chip', () => {
  it('shows /jarvis-* commands and JARVIS skill names', async () => {
    bridge = createBridge();
    const info = bridge.handlers['app:info']!(undefined) as { chip: { name: string } };
    bridge.handlers['app:info'] = () => ({ ...info, chip: { ...info.chip, name: 'JARVIS' } });
    bridge.handlers['skills:list'] = () => [
      { id: 'friday-mode', name: 'FRIDAY Engineering Mode', description: 'Rigorous engineering', whenToUse: '', tools: [], permissions: [], enabled: true, builtIn: true, requiresReview: false, path: '/x', updatedAt: now(), lastRunAt: null, runCount: 0, failureCount: 0 },
    ];
    bridge.install();
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'engineering' }));
    const ex = await screen.findByTestId('engineering-examples');
    expect(ex).toHaveTextContent('/jarvis-mode');
    expect(ex).toHaveTextContent('/jarvis-blast-radius');
    expect(ex).not.toHaveTextContent('/friday-');
    expect(screen.getByText(/Start one in chat with \/jarvis-mode/)).toBeInTheDocument();

    // The / picker in chat finds it by the JARVIS command and shows the JARVIS name.
    act(() => useApp.getState().navigate({ name: 'chat', conversationId: 'c1' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add skills' }));
    await userEvent.keyboard('jarvis-mode');
    expect(await screen.findByText('JARVIS Engineering Mode')).toBeInTheDocument();
    expect(screen.getByText('/jarvis-mode')).toBeInTheDocument();
  });
});
