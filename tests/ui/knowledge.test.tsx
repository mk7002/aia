// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { EntityDetail, KgEdge, KgEntity, KnowledgeAnswer } from '../../src/shared/knowledge';
import { createBridge, now, type FakeBridge } from './fakeBridge';

let bridge: FakeBridge;
const initial = useApp.getState();
beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  useApp.setState({ ...initial, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [] }, true);
});
afterEach(() => cleanup());

const ent = (id: string, over: Partial<KgEntity> = {}): KgEntity => ({
  id,
  type: 'decision',
  key: id,
  name: `Record ${id}`,
  summary: '',
  projectId: 'p1',
  category: 'decision',
  props: {},
  sources: [{ type: 'memory', ref: 'm1' }],
  confidence: 1,
  provenance: 'derived',
  status: 'active',
  flags: [],
  observedAt: now(),
  createdAt: now(),
  updatedAt: now(),
  ...over,
});
const edge = (id: string, from: string, to: string, type: KgEdge['type'] = 'DECISION_AFFECTS_FILE'): KgEdge => ({ id, type, fromId: from, toId: to, projectId: 'p1', confidence: 1, provenance: 'derived', sources: [], createdAt: now() });

const decision = ent('d1', { name: 'Handle Android notifications in NotificationHandler', summary: 'The activity can be destroyed' });
const file = ent('f1', { type: 'file', category: null, name: 'NotificationHandler.kt', sources: [{ type: 'file', ref: '/Users/me/app/NotificationHandler.kt' }] });
const commit = ent('c1', { type: 'commit', category: null, name: 'fix: notification crash', provenance: 'derived', sources: [{ type: 'commit', ref: 'abc1234def', context: '/Users/me/app' }] });
const guess = ent('b1', { type: 'bug', category: null, name: 'notification crash when payload is empty', provenance: 'inferred', confidence: 0.6, flags: ['outdated'] });

async function open() {
  bridge = createBridge();
  const calls: Array<[string, unknown]> = [];
  const track = (c: string, res: unknown) => (req: unknown) => (calls.push([c, req]), typeof res === 'function' ? (res as (r: unknown) => unknown)(req) : res);
  Object.assign(bridge.handlers, {
    'knowledge:stats': () => ({ entities: { decision: 1, file: 1, commit: 1, bug: 1 }, edges: 3, knowledge: {}, review: { duplicate: 0, conflict: 0, outdated: 1, undocumented: 0 }, lastIndexedAt: now(), lastConsolidatedAt: null, indexing: false }),
    'knowledge:query': track('query', (): KnowledgeAnswer => ({
      query: 'why',
      intent: 'why',
      interpreted: { projectId: 'p1', projectName: 'inbox-app' },
      hits: [
        { entity: decision, score: 1, reasons: ['keyword'] },
        { entity: commit, score: 0.5, reasons: ['graph via BUG_FIXED_BY_COMMIT'], via: { relation: 'BUG_FIXED_BY_COMMIT', from: 'notification crash' } },
      ],
      messages: [{ conversationId: 'c1', messageId: 'msg1', title: 'Notifications (user, 2026-11-01)', snippet: 'the activity gets killed', createdAt: '' }],
      memories: [],
      tookMs: 4,
      notes: ['Semantic (embedding) search is not available: the Claude backends FRIDAY uses do not provide embeddings.'],
    })),
    'knowledge:entity': track('entity', (req: { id: string }): EntityDetail => {
      const e = [decision, file, commit, guess].find((x) => x.id === req.id) ?? decision;
      return {
        entity: e,
        graph: req.id === 'f1' ? { nodes: [file, commit], edges: [edge('e2', 'c1', 'f1', 'COMMIT_MODIFIES_FILE')], truncated: false } : { nodes: [e, file, guess], edges: [edge('e1', e.id, 'f1'), edge('e3', 'b1', e.id, 'BUG_IN_FILE')], truncated: false },
        versions: e.id === 'd1' ? [{ id: 'v1', entityId: 'd1', snapshot: e, reason: 'edit', actor: 'user', createdAt: now() }] : [],
      };
    }),
    'knowledge:update': track('update', () => decision),
    'knowledge:delete': track('delete', () => ({ ...decision, status: 'deleted' })),
    'knowledge:restore': track('restore', () => decision),
    'knowledge:dismiss': track('dismiss', () => guess),
    'knowledge:list': track('list', (req: { flagged?: string }) => (req.flagged === 'outdated' ? { items: [guess], total: 1 } : req.flagged ? { items: [], total: 0 } : { items: [decision], total: 1 })),
    'knowledge:timeline': () => [{ period: '2026-11', items: [commit, decision] }],
    'knowledge:rebuild': track('rebuild', () => ({ projects: 1, files: 10, symbols: 3, imports: 2, commits: 4, tasks: 2, conversations: 1, decisions: 1, findings: 0, tookMs: 800 })),
  });
  bridge.install();
  render(<App />);
  await screen.findByTestId('friday-status');
  act(() => useApp.getState().navigate({ name: 'knowledge' }));
  await screen.findByTestId('knowledge-stats');
  return calls;
}

describe('Knowledge Explorer', () => {
  it('answers a question with cited records, conversations and how each was found', async () => {
    const calls = await open();
    await userEvent.click(within(await screen.findByTestId('knowledge-examples')).getByText('Why did we change notification handling in Android?'));
    const answer = await screen.findByTestId('knowledge-answer');
    expect(calls.find((c) => c[0] === 'query')![1]).toMatchObject({ text: 'Why did we change notification handling in Android?', expand: false });
    expect(answer).toHaveTextContent('Handle Android notifications in NotificationHandler');
    expect(answer).toHaveTextContent('via BUG_FIXED_BY_COMMIT from “notification crash”');
    expect(answer).toHaveTextContent('Notifications (user, 2026-11-01)');
    expect(answer).toHaveTextContent('embeddings');
    expect(answer).toHaveTextContent('project inbox-app');
  });

  it('shows details with provenance, confidence, sources and relationships; edits, deletes (confirmed) and restores', async () => {
    const calls = await open();
    await userEvent.type(screen.getByLabelText('Ask the knowledge graph'), 'notifications{Enter}');
    await userEvent.click((await screen.findAllByTestId('knowledge-row'))[0]!);
    const panel = await screen.findByTestId('knowledge-entity');
    expect(panel).toHaveTextContent('Copied from FRIDAY’s own records');
    expect(within(panel).getByTestId('entity-confidence')).toHaveTextContent('100%');
    expect(within(panel).getByTestId('entity-sources')).toHaveTextContent('memory');
    expect(within(panel).getByTestId('entity-relations')).toHaveTextContent('→ DECISION_AFFECTS_FILE');
    expect(within(panel).getByTestId('entity-relations')).toHaveTextContent('← BUG_IN_FILE');

    await userEvent.click(within(panel).getByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog', { name: 'Correct this record' });
    const title = within(dialog).getByDisplayValue('Handle Android notifications in NotificationHandler');
    await userEvent.clear(title);
    await userEvent.type(title, 'Handle notifications in NotificationHandler');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c[0] === 'update')![1]).toMatchObject({ id: 'd1', name: 'Handle notifications in NotificationHandler', category: 'decision' }));

    await userEvent.click(within(panel).getByRole('button', { name: 'Delete' }));
    expect(calls.some((c) => c[0] === 'delete')).toBe(false); // asks first
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Delete this record?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(calls.find((c) => c[0] === 'delete')![1]).toEqual({ id: 'd1' }));

    await userEvent.click(within(within(panel).getByTestId('entity-versions')).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(calls.find((c) => c[0] === 'restore')![1]).toEqual({ versionId: 'v1' }));
  });

  it('draws the neighbourhood as a graph and loads more on double-click (lazy)', async () => {
    const calls = await open();
    act(() => useApp.getState().navigate({ name: 'knowledge', entityId: 'd1' }));
    const graph = await screen.findByTestId('knowledge-graph');
    expect(within(graph).getAllByTestId('graph-node')).toHaveLength(3);
    fireEvent.doubleClick(within(graph).getByRole('button', { name: 'file: NotificationHandler.kt' }));
    await waitFor(() => expect(within(screen.getByTestId('knowledge-graph')).getAllByTestId('graph-node')).toHaveLength(4)); // + the commit
    expect(calls.filter((c) => c[0] === 'entity').map((c) => (c[1] as { id: string }).id)).toContain('f1');
    // Type filters hide nodes without reloading.
    await userEvent.click(screen.getByRole('button', { name: /^bug \(1\)/ }));
    expect(within(screen.getByTestId('knowledge-graph')).getAllByTestId('graph-node')).toHaveLength(3);
  });

  it('review queue: flagged records can be dismissed; timeline and re-index work', async () => {
    const calls = await open();
    await userEvent.click(screen.getByRole('button', { name: /Review/ }));
    const review = await screen.findByTestId('knowledge-review');
    expect(review).toHaveTextContent('The files it describes no longer exist');
    expect(review).toHaveTextContent('inferred');
    await userEvent.click(within(review).getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(calls.find((c) => c[0] === 'dismiss')![1]).toEqual({ id: 'b1', flag: 'outdated' }));

    await userEvent.click(screen.getByRole('button', { name: 'Timeline' }));
    expect(await screen.findByTestId('knowledge-timeline')).toHaveTextContent('2026-11 · 2');
    await userEvent.click(screen.getByRole('button', { name: 'Re-index' }));
    await waitFor(() => expect(calls.some((c) => c[0] === 'rebuild')).toBe(true));
  });
});
