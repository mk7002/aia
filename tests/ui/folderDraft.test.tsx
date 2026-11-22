// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { flushDrafts, resetDrafts } from '../../src/renderer/src/lib/drafts';
import { useApp } from '../../src/renderer/src/state/store';
import { conversation, createBridge, type FakeBridge } from './fakeBridge';

let bridge: FakeBridge;
const initial = useApp.getState();

beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  localStorage.clear();
  resetDrafts();
});
afterEach(() => cleanup());

async function renderAt(route: Parameters<typeof initial.navigate>[0]) {
  useApp.setState({ ...initial, route, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [] }, true);
  bridge = createBridge({ conversations: [conversation('c1', 'Gradle issue'), conversation('c2', 'Expo docs')] });
  bridge.install();
  render(<App />);
  await screen.findByTestId('friday-status');
  act(() => useApp.getState().navigate(route));
}
const callsTo = (c: string) => bridge.calls.filter((x) => x.channel === c);

describe('folder dialog', () => {
  it('lets you paste a path, and still offers Browse…', async () => {
    await renderAt({ name: 'projects' });
    bridge.handlers['app:selectDirectory'] = (req) => ((req as { path?: string }).path ? '/Users/me/stocks' : '/Users/me/browsed');
    bridge.handlers['projects:add'] = () => ({ id: 'p1', name: 'stocks', fileCount: 3 });

    await userEvent.click(await screen.findByRole('button', { name: 'Add existing project' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an existing project' });
    const field = screen.getByLabelText(/Paste a folder path/);
    expect(field).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Use this path' })).toBeDisabled();
    await userEvent.type(field, '~/stocks{Enter}');
    await waitFor(() => expect(callsTo('app:selectDirectory')[0]!.req).toEqual({ title: 'Add an existing project', path: '~/stocks' }));
    await waitFor(() => expect(callsTo('projects:add')[0]!.req).toEqual({ path: '/Users/me/stocks' }));
    expect(dialog).not.toBeInTheDocument();

    // A path that doesn't exist: the error shows and the dialog stays open.
    bridge.handlers['app:selectDirectory'] = () => {
      throw Object.assign(new Error('There is no folder at /nope.'), { category: 'not_found' });
    };
    await userEvent.click(screen.getByRole('button', { name: 'Add existing project' }));
    await userEvent.type(await screen.findByLabelText(/Paste a folder path/), '/nope');
    await userEvent.click(screen.getByRole('button', { name: 'Use this path' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('There is no folder at /nope.');

    // Browse… opens the normal picker.
    bridge.handlers['app:selectDirectory'] = () => '/Users/me/browsed';
    await userEvent.click(screen.getByRole('button', { name: 'Browse…' }));
    await waitFor(() => expect(callsTo('app:selectDirectory').at(-1)!.req).toEqual({ title: 'Add an existing project' }));
    await waitFor(() => expect(callsTo('projects:add').at(-1)!.req).toEqual({ path: '/Users/me/browsed' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('chat drafts', () => {
  it('keeps unsent text per conversation while you move around', async () => {
    await renderAt({ name: 'chat', conversationId: 'c1' });
    const box = () => screen.getByLabelText(/^Message /) as HTMLTextAreaElement;
    await userEvent.type(await screen.findByLabelText(/^Message /), 'half-written thought');

    act(() => useApp.getState().navigate({ name: 'dashboard' }));
    await waitFor(() => expect(screen.queryByLabelText(/^Message /)).toBeNull());
    act(() => useApp.getState().navigate({ name: 'chat', conversationId: 'c1' }));
    await waitFor(() => expect(box().value).toBe('half-written thought'));

    // Another conversation has its own (empty) draft; coming back restores the first.
    act(() => useApp.getState().navigate({ name: 'chat', conversationId: 'c2' }));
    await waitFor(() => expect(box().value).toBe(''));
    await userEvent.type(box(), 'expo notes');
    act(() => useApp.getState().navigate({ name: 'chat', conversationId: 'c1' }));
    await waitFor(() => expect(box().value).toBe('half-written thought'));

    // Saved to local storage, so it also survives a restart.
    flushDrafts();
    const stored = JSON.parse(localStorage.getItem('friday:drafts')!) as Record<string, { text: string }>;
    expect(stored.c1!.text).toBe('half-written thought');
    expect(stored.c2!.text).toBe('expo notes');

    // Sending clears it.
    await userEvent.type(box(), '{Enter}');
    await waitFor(() => expect(callsTo('chat:send')).toHaveLength(1));
    await waitFor(() => expect(box().value).toBe(''));
    flushDrafts();
    expect(JSON.parse(localStorage.getItem('friday:drafts')!).c1).toBeUndefined();
  });
});
