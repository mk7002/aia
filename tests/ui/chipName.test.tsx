// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { AppInfo } from '../../src/shared/types';
import { createBridge } from './fakeBridge';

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
      challengeTick: 0,
    },
    true,
  );
});
afterEach(() => cleanup());

describe('the assistant is named after the loaded memory chip', () => {
  it('says JARVIS (not FRIDAY) across screens when the JARVIS chip is loaded', async () => {
    const b = createBridge({ conversations: [] });
    const info = b.handlers['app:info']!({}) as AppInfo;
    b.handlers['app:info'] = () => ({ ...info, chip: { ...info.chip, name: 'Jarvis' } });
    b.handlers['shortcuts:list'] = () => [];
    b.handlers['challenges:list'] = () => [];
    b.install();
    render(<App />);
    await screen.findByTestId('friday-status');

    act(() => useApp.getState().navigate({ name: 'challenges' }));
    expect((await screen.findAllByRole('button', { name: 'Plan with JARVIS' })).length).toBeGreaterThan(0);
    expect(screen.getByText(/let JARVIS coach you/)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Plan with JARVIS' })[0]!);
    expect(screen.getByRole('dialog', { name: 'Plan with JARVIS' })).toHaveTextContent(
      'JARVIS suggests small daily challenges',
    );
    await userEvent.keyboard('{Escape}');

    act(() => useApp.getState().navigate({ name: 'shortcuts' }));
    expect(await screen.findByText(/describe what you want and JARVIS drafts it/)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: /New shortcut/ })[0]!);
    expect(screen.getByRole('menuitem', { name: /Describe it to JARVIS/ })).toBeInTheDocument();

    act(() => useApp.getState().navigate({ name: 'memory' }));
    expect(await screen.findByText(/Tell JARVIS “remember that…”/)).toBeInTheDocument();

    act(() => useApp.getState().navigate({ name: 'chat', conversationId: null }));
    expect(await screen.findByText(/JARVIS can build projects/)).toBeInTheDocument();

    const body = document.body.textContent ?? '';
    expect(
      within(document.body).queryByText(/Plan with FRIDAY|Describe it to FRIDAY|Tell FRIDAY/),
    ).toBeNull();
    expect(body).not.toMatch(/FRIDAY can build projects/);
  });
});
