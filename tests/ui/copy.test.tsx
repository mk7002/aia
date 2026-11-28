// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { Message } from '../../src/shared/types';
import { createBridge, now, type FakeBridge } from './fakeBridge';

let bridge: FakeBridge;
const initial = useApp.getState();

beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  // As in the real app: the window denies clipboard permission to the page.
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: () => Promise.reject(new Error('Write permission denied.')) },
    configurable: true,
  });
});
afterEach(() => cleanup());

describe('copy buttons', () => {
  it('copy a chat response and a code block through FRIDAY, not the blocked browser clipboard', async () => {
    useApp.setState({ ...initial, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [] }, true);
    bridge = createBridge();
    const reply: Message = {
      id: 'm2',
      conversationId: 'c1',
      role: 'assistant',
      text: 'Run this:\n\n```bash\nnpm test\n```',
      createdAt: now(),
      taskId: null,
      status: 'complete',
    };
    bridge.handlers['chat:getMessages'] = () => [reply];
    const copied: string[] = [];
    bridge.handlers['app:copy'] = (req) => void copied.push((req as { text: string }).text);
    bridge.install();
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'chat', conversationId: 'c1' }));

    await userEvent.click(await screen.findByRole('button', { name: 'Copy code' }));
    await waitFor(() => expect(copied).toEqual(['npm test']));
    expect(screen.getByRole('button', { name: 'Copy code' })).toHaveTextContent('Copied');

    await userEvent.click(screen.getByRole('button', { name: 'Copy response' }));
    await waitFor(() => expect(copied).toEqual(['npm test', reply.text]));
  });
});
