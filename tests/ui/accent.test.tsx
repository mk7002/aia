// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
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
    },
    true,
  );
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('style');
});

describe('custom accent colour', () => {
  it('picks a custom colour, previews it, saves it, and switching back to a preset clears it', async () => {
    const b = createBridge();
    b.install();
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'settings', section: 'appearance' }));
    const group = await screen.findByRole('radiogroup', { name: 'Accent colour' });
    const root = document.documentElement;

    await userEvent.click(within(group).getByRole('radio', { name: 'Custom' }));
    const panel = await screen.findByTestId('custom-accent');
    await userEvent.click(within(panel).getByRole('button', { name: 'Use #f97316' }));
    expect(root.style.getPropertyValue('--accent')).toBe('#f97316'); // instant preview
    await waitFor(() =>
      expect(b.calls.filter((c) => c.channel === 'settings:update').at(-1)?.req).toEqual({
        appearance: { accent: 'custom', customAccent: '#f97316' },
      }),
    );
    await waitFor(() => expect(root.dataset.accent).toBe('custom'));
    expect(within(group).getByRole('radio', { name: 'Custom' })).toHaveAttribute('aria-checked', 'true');

    // Any colour, typed as hex; a dark one is lifted so text stays readable.
    const hex = within(panel).getByLabelText('Custom colour hex');
    await userEvent.clear(hex);
    await userEvent.type(hex, '#1e3a8a');
    await waitFor(() =>
      expect(b.calls.filter((c) => c.channel === 'settings:update').at(-1)?.req).toEqual({
        appearance: { accent: 'custom', customAccent: '#1e3a8a' },
      }),
    );
    expect(panel).toHaveTextContent(/Shown lighter .* so text stays readable on the dark theme/);
    expect(root.style.getPropertyValue('--accent')).not.toBe('#1e3a8a');

    // The native colour picker works too; invalid text is ignored.
    fireEvent.change(within(panel).getByLabelText('Pick a custom colour'), { target: { value: '#10b981' } });
    expect(root.style.getPropertyValue('--accent')).toBe('#10b981');
    await userEvent.clear(hex);
    await userEvent.type(hex, 'zzz{Enter}');
    expect(hex).toHaveValue('#10b981');

    await userEvent.click(within(group).getByRole('radio', { name: /violet/i }));
    await waitFor(() => expect(root.dataset.accent).toBe('violet'));
    expect(root.style.getPropertyValue('--accent')).toBe('');
  });
});
