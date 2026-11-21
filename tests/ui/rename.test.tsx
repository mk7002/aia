// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { Conversation } from '../../src/shared/types';
import { conversation, createBridge, type FakeBridge } from './fakeBridge';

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
    },
    true,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(): FakeBridge {
  let list: Conversation[] = [conversation('c1', 'Gradle issue'), conversation('c2', 'New conversation')];
  const b = createBridge({ conversations: list });
  Object.assign(b.handlers, {
    'chat:listConversations': () => list,
    'chat:renameConversation': ({ id, title }: { id: string; title: string }) => {
      list = list.map((c) => (c.id === id ? { ...c, title: title.trim() } : c));
      return list.find((c) => c.id === id);
    },
    'chat:suggestTitle': () => ({ title: 'Expo docs weekly plan' }),
    'chat:deleteConversation': ({ id }: { id: string }) => void (list = list.filter((c) => c.id !== id)),
  });
  b.install();
  return b;
}

const sidebar = () => screen.getByRole('navigation', { name: 'Main' }).closest('aside')!;

describe('renaming conversations', () => {
  it('renames from the chat header: click the title, Enter saves, Escape cancels, ✨ suggests', async () => {
    const b = setup();
    render(<App />);
    await userEvent.click(
      await within(await screen.findByRole('heading', { name: 'Gradle issue' })).findByRole('button'),
    );
    let input = screen.getByLabelText('Conversation title');
    await userEvent.clear(input);
    await userEvent.type(input, 'Android build fix{Enter}');
    await waitFor(() =>
      expect(b.calls.find((c) => c.channel === 'chat:renameConversation')?.req).toEqual({
        id: 'c1',
        title: 'Android build fix',
      }),
    );
    expect(await screen.findByRole('heading', { name: 'Android build fix' })).toBeInTheDocument();
    expect(within(sidebar()).getByText('Android build fix')).toBeInTheDocument();

    await userEvent.click(
      within(screen.getByRole('heading', { name: 'Android build fix' })).getByRole('button'),
    );
    input = screen.getByLabelText('Conversation title');
    await userEvent.type(input, ' nope{Escape}');
    expect(screen.getByRole('heading', { name: 'Android build fix' })).toBeInTheDocument();
    expect(b.calls.filter((c) => c.channel === 'chat:renameConversation')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await userEvent.click(screen.getByRole('button', { name: 'Suggest a title' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Conversation title')).toHaveValue('Expo docs weekly plan'),
    );
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'Expo docs weekly plan' })).toBeInTheDocument();
  });

  it('renames from the sidebar by double-click or the ⋯ menu, names it for you, and deletes', async () => {
    const b = setup();
    render(<App />);
    const side = await waitFor(() => {
      const s = sidebar();
      within(s).getByText('New conversation');
      return s;
    });
    await userEvent.dblClick(within(side).getByText('New conversation'));
    const input = within(side).getByLabelText('Conversation title');
    await userEvent.clear(input);
    await userEvent.type(input, 'Expo docs');
    fireEvent.blur(input); // clicking away saves
    await waitFor(() => expect(within(side).getByText('Expo docs')).toBeInTheDocument());
    expect(b.calls.find((c) => c.channel === 'chat:renameConversation')?.req).toEqual({
      id: 'c2',
      title: 'Expo docs',
    });

    await userEvent.click(within(side).getByRole('button', { name: 'Conversation actions: Expo docs' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Name it for me' }));
    expect(await within(side).findByText('Expo docs weekly plan')).toBeInTheDocument();
    expect(await screen.findByText('Renamed to “Expo docs weekly plan”')).toBeInTheDocument();

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await userEvent.click(
      within(side).getByRole('button', { name: 'Conversation actions: Expo docs weekly plan' }),
    );
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    await waitFor(() => expect(within(side).queryByText('Expo docs weekly plan')).not.toBeInTheDocument());
    expect(b.calls.find((c) => c.channel === 'chat:deleteConversation')?.req).toEqual({ id: 'c2' });
  });
});
