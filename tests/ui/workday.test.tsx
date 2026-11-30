// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { Briefing, ConnectionStatus, WorkMeeting, WorkTask } from '../../src/shared/workday';
import { createBridge, now, type FakeBridge } from './fakeBridge';

let bridge: FakeBridge;
const initial = useApp.getState();
beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  useApp.setState({ ...initial, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [] }, true);
});
afterEach(() => cleanup());

const status = (connected: boolean): ConnectionStatus => ({
  slack: { connected, team: connected ? 'Acme' : null, user: connected ? 'milind' : null, lastSyncAt: connected ? now() : null, error: null, scopes: ['channels:history', 'im:history'] },
  google: { connected: false, email: null, clientConfigured: false, lastSyncAt: null, error: null, scopes: ['openid', 'email'] },
  syncing: false,
  pendingExtraction: 0,
});
const task = (over: Partial<WorkTask> = {}): WorkTask => ({
  id: 'w1',
  kind: 'task',
  title: 'Finish the iOS SDK login fix',
  description: 'Blocks 2.4',
  assignee: 'me',
  assigner: 'Priya Shah',
  assignment: 'explicit',
  sourceType: 'slack',
  sourceUrl: 'https://acme.slack.com/archives/C1/p1',
  evidence: [{ sourceType: 'slack', sourceId: 'slack:C1:1', quote: 'can you finish the iOS SDK login fix by Friday?', url: 'https://acme.slack.com/archives/C1/p1', speaker: 'Priya Shah', at: now(), where: '#eng' }],
  deadline: '2026-12-04',
  deadlineText: 'by Friday',
  priority: 'high',
  status: 'new',
  review: 'proposed',
  confidence: 0.95,
  flags: ['deadline_conflict'],
  related: [{ sourceId: 'gcal:ev1', deadline: '2026-12-05', deadlineText: 'Saturday' }],
  createdAt: now(),
  updatedAt: now(),
  completedAt: null,
  ...over,
});
const meeting = (over: Partial<WorkMeeting>): WorkMeeting => ({ id: 'gcal:x', title: 'Design review', startAt: now(), endAt: now(), organizer: null, participants: ['Priya Shah'], htmlLink: null, meetCode: 'kkk-llll-mmm', transcriptStatus: 'unavailable', analysis: null, analyzedAt: null, taskIds: [], ...over });
const briefing = (t: WorkTask): Briefing => ({ date: '2026-11-30', top: [t], overdue: [], dueToday: [], upcoming: [t], meetingsToday: [], meetingSummaries: [meeting({})], fromMeetings: [], importantSlack: [], awaitingResponse: [], blockers: [], unfinishedYesterday: [], needsReview: 1, summary: null, summaryIsAi: false, generatedAt: now() });

async function open(connected = true, taskOverride: Partial<WorkTask> = {}) {
  bridge = createBridge();
  const calls: Array<[string, unknown]> = [];
  let current = task(taskOverride);
  Object.assign(bridge.handlers, {
    'workday:status': () => status(connected),
    'workday:briefing': (req: { withSummary?: boolean }) => ({ ...briefing(current), ...(req?.withSummary ? { summary: 'Focus on the iOS SDK login fix.', summaryIsAi: true } : {}) }),
    'workday:tasks': () => [current],
    'workday:updateTask': (req: Record<string, unknown>) => (calls.push(['update', req]), (current = { ...current, ...(req as Partial<WorkTask>) }), current),
    'workday:meetings': () => [meeting({}), meeting({ id: 'gcal:y', title: 'Engineering sync', transcriptStatus: 'available', analysis: { points: [{ text: 'Walked through 2.4', evidence: [{ sourceType: 'meet', sourceId: 'gcal:y', quote: 'go through the 2.4 release', url: 'https://calendar.google.com/e', speaker: 'Priya Shah', at: now(), where: 'Engineering sync', position: '00:00:05' }] }], decisions: [], questions: [] } })],
    'workday:search': (req: { question: string }) => (req.question.includes('Kubernetes') ? { question: req.question, interpreted: { intent: 'assigned' }, tasks: [], items: [], meetings: [], messages: [], answer: 'There isn’t enough evidence in your synced Slack messages and meetings to answer this.', insufficient: true } : { question: req.question, interpreted: { intent: 'assigned' }, tasks: [current], items: [], meetings: [], messages: [], answer: 'Priya asked you to finish the iOS SDK login fix by Friday [1].', insufficient: false }),
    'workday:connectSlack': (req: unknown) => (calls.push(['connectSlack', req]), status(true)),
    'workday:slackManifest': () => 'display_information: …',
    'workday:draftReply': (req: unknown) => (calls.push(['draftReply', req]), { draft: 'Hi Priya — yes, I’ll review PR #812 before lunch.', channel: '@Priya Shah', permalink: 'https://acme.slack.com/archives/C1/p1' }),
    'workday:toChat': (req: unknown) => (calls.push(['toChat', req]), { conversationId: 'cNew', runId: 'r1' }),
    'app:openExternal': (req: unknown) => (calls.push(['open', req]), undefined),
    'app:copy': (req: unknown) => (calls.push(['copy', req]), undefined),
  });
  bridge.install();
  render(<App />);
  await screen.findByTestId('friday-status');
  act(() => useApp.getState().navigate({ name: 'workday' }));
  return calls;
}

describe('Workday screen', () => {
  it('briefing shows tasks with evidence; you confirm, change status and edit (conflicting deadline)', async () => {
    const calls = await open();
    const card = (await screen.findAllByTestId('work-task'))[0]!;
    expect(card).toHaveTextContent('assigned to you');
    expect(card).toHaveTextContent('to review');
    expect(card).toHaveTextContent('deadlines differ');
    expect(card).toHaveTextContent('Also said: 2026-12-05 (“Saturday”)');
    await userEvent.click(within(card).getByRole('button', { name: /Evidence \(1\)/ }));
    expect(within(card).getByTestId('evidence')).toHaveTextContent('“can you finish the iOS SDK login fix by Friday?”');
    await userEvent.click(within(card).getByRole('button', { name: /Open in Slack/ }));
    expect(calls).toContainEqual(['open', { url: 'https://acme.slack.com/archives/C1/p1' }]);

    await userEvent.click(within(card).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(calls).toContainEqual(['update', { id: 'w1', review: 'confirmed' }]));
    await userEvent.selectOptions(within(card).getByLabelText('Status of Finish the iOS SDK login fix'), 'blocked');
    await waitFor(() => expect(calls).toContainEqual(['update', { id: 'w1', status: 'blocked' }]));

    await userEvent.click(within(card).getByRole('button', { name: 'Edit' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit task' });
    const date = within(dialog).getByLabelText('Deadline');
    await userEvent.clear(date);
    await userEvent.type(date, '2026-12-05');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.find((c) => c[0] === 'update' && (c[1] as { deadline?: string }).deadline)![1]).toMatchObject({ deadline: '2026-12-05', clearFlag: 'deadline_conflict' }));

    // The AI summary is written only on request, and labelled.
    await userEvent.click(screen.getByRole('button', { name: 'Write morning briefing' }));
    expect(await screen.findByTestId('briefing-summary')).toHaveTextContent('Focus on the iOS SDK login fix.');
    expect(screen.getByText('AI summary — from the items below only')).toBeInTheDocument();
  });

  it('meetings without a transcript say so instead of summarizing', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Meetings' }));
    const list = await screen.findByTestId('meetings');
    await userEvent.click(within(list).getByText('Design review'));
    expect(list).toHaveTextContent('Not analyzed: no transcript is available');
    await userEvent.click(within(list).getByText('Engineering sync'));
    expect(list).toHaveTextContent('Walked through 2.4');
    expect(list).toHaveTextContent('at 00:00:05');
  });

  it('drafts a Slack reply (never sent) and hands a task to the chat', async () => {
    const calls = await open(true, { kind: 'request', title: 'Review Priya’s PR #812' });
    const card = (await screen.findAllByTestId('work-task'))[0]!;
    await userEvent.click(within(card).getByRole('button', { name: 'Draft reply' }));
    await waitFor(() => expect(calls).toContainEqual(['draftReply', { id: 'w1' }]));
    const box = await screen.findByTestId('reply-draft');
    expect(box).toHaveTextContent('I’ll review PR #812 before lunch');
    expect(box).toHaveTextContent('Draft — not sent');
    await userEvent.click(within(box).getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(calls.some((c) => c[0] === 'copy')).toBe(true));

    await userEvent.click(within(card).getByRole('button', { name: /^Do with / }));
    await waitFor(() => expect(calls).toContainEqual(['toChat', { id: 'w1' }]));
    await waitFor(() => expect(useApp.getState().route).toEqual({ name: 'chat', conversationId: 'cNew' }));
  });

  it('answers with evidence, and says so when there isn’t enough', async () => {
    await open();
    await userEvent.click(screen.getByRole('button', { name: /^Ask / }));
    await userEvent.type(screen.getByLabelText('Ask about your work'), 'Did anyone assign me an iOS SDK task?{Enter}');
    const a = await screen.findByTestId('work-answer');
    expect(a).toHaveTextContent('Priya asked you to finish the iOS SDK login fix by Friday [1].');
    expect(a).toHaveTextContent('AI, from the sources below');
    expect(within(a).getAllByTestId('work-task')).toHaveLength(1);
    await userEvent.clear(screen.getByLabelText('Ask about your work'));
    await userEvent.type(screen.getByLabelText('Ask about your work'), 'Did anyone assign me a Kubernetes task?{Enter}');
    await waitFor(() => expect(screen.getByTestId('work-answer')).toHaveTextContent('There isn’t enough evidence'));
  });

  it('not connected: opens Connections; the Slack token is sent once and cleared from the form', async () => {
    const calls = await open(false);
    const conn = await screen.findByTestId('work-connections');
    const field = within(conn).getByLabelText('Slack user token');
    expect(field).toHaveAttribute('type', 'password');
    await userEvent.type(field, 'xoxp-1111-2222-3333-abcdefabcdef');
    await userEvent.click(within(conn).getAllByRole('button', { name: 'Connect' })[0]!);
    await waitFor(() => expect(calls).toContainEqual(['connectSlack', { token: 'xoxp-1111-2222-3333-abcdefabcdef' }]));
    expect(document.body.textContent).not.toContain('xoxp-1111');
  });
});
