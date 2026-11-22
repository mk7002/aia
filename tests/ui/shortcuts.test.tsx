// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { Shortcut, ShortcutRun } from '../../src/shared/shortcuts';
import { createBridge, now, type FakeBridge } from './fakeBridge';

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
      shortcutRuns: {},
    },
    true,
  );
});
afterEach(() => cleanup());

const shortcut = (over: Partial<Shortcut> = {}): Shortcut => ({
  id: 'sc1',
  name: 'Build app from branch',
  description: 'Builds the APK',
  folder: '/Users/me/my-app',
  icon: 'Smartphone',
  color: '#22d3ee',
  inputs: [{ id: 'branch', label: 'Branch', type: 'git_branch', default: 'main' }],
  steps: [
    { id: 'stash', type: 'git', params: { folder: '{{folder}}', action: 'stash' } },
    {
      id: 'build',
      type: 'command',
      params: { folder: '{{folder}}', program: 'flutter', args: ['build', 'apk'] },
    },
    { id: 'find', type: 'find_file', params: { folder: '{{folder}}', pattern: 'build/**/*.apk' } },
  ],
  notifyOnFinish: true,
  pinned: true,
  trusted: false,
  createdAt: now(),
  updatedAt: now(),
  lastRunAt: null,
  lastStatus: null,
  ...over,
});

function setup(list: Shortcut[]): FakeBridge {
  const b = createBridge();
  let items = list;
  Object.assign(b.handlers, {
    'shortcuts:list': () => items,
    'shortcuts:runs': () => [],
    'shortcuts:trust': ({ id }: { id: string }) => {
      items = items.map((s) => (s.id === id ? { ...s, trusted: true } : s));
      return items.find((s) => s.id === id);
    },
    'shortcuts:branches': () => ['main', 'release', 'feature/login'],
    'shortcuts:run': ({ id, inputs }: { id: string; inputs: Record<string, string> }) =>
      run(id, inputs, 'running'),
    'shortcuts:reveal': () => undefined,
    'shortcuts:save': ({ shortcut: d }: { shortcut: Shortcut }) => {
      const s = { ...shortcut({ id: 'new1' }), ...d, id: 'new1', trusted: false };
      items = [...items, s];
      return s;
    },
    'skills:list': () => [],
  });
  b.install();
  return b;
}

const run = (
  id: string,
  inputs: Record<string, string>,
  status: ShortcutRun['status'],
  done = 0,
): ShortcutRun => ({
  id: 'r1',
  shortcutId: id,
  shortcutName: 'Build app from branch',
  status,
  inputs,
  steps: ['Save uncommitted changes', '$ flutter build apk', 'Find newest build/**/*.apk'].map(
    (label, i) => ({
      stepId: `s${i}`,
      label,
      status:
        i < done
          ? 'done'
          : i === done && status === 'running'
            ? 'running'
            : status === 'completed'
              ? 'done'
              : 'pending',
      output: i === 2 && status === 'completed' ? '/Users/me/my-app/build/app.apk' : null,
      error: null,
      startedAt: null,
      finishedAt: null,
    }),
  ),
  output: status === 'completed' ? '/Users/me/my-app/build/app.apk' : null,
  outputIsPath: status === 'completed',
  taskId: 't1',
  startedAt: now(),
  finishedAt: status === 'completed' ? now() : null,
});

describe('shortcuts screen', () => {
  it('reviews, asks for the branch, runs with live progress and shows the result path', async () => {
    const b = setup([shortcut()]);
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'shortcuts' }));
    const tile = await screen.findByTestId('shortcut-Build app from branch');
    expect(tile).toHaveTextContent('needs review');
    await userEvent.click(within(tile).getByRole('button', { name: 'Run Build app from branch' }));

    const review = screen.getByRole('dialog', { name: 'Review “Build app from branch”' });
    expect(review).toHaveTextContent('git stash (save uncommitted changes, incl. new files) in ~/my-app');
    expect(review).toHaveTextContent('$ flutter build apk (in ~/my-app)');
    expect(within(review).getAllByText('changes your Mac')).toHaveLength(2);
    expect(review).toHaveTextContent('Find newest build/**/*.apk in ~/my-app');
    await userEvent.click(within(review).getByRole('button', { name: /Allow & run/ }));

    const ask = await screen.findByRole('dialog', { name: 'Build app from branch' });
    const branch = await within(ask).findByRole('combobox', { name: 'Branch' });
    await userEvent.selectOptions(branch, 'release');
    await userEvent.click(within(ask).getByRole('button', { name: 'Run' }));
    await waitFor(() =>
      expect(b.calls.find((c) => c.channel === 'shortcuts:run')?.req).toEqual({
        id: 'sc1',
        inputs: { branch: 'release' },
      }),
    );

    act(() => b.emit({ type: 'shortcut_run', run: run('sc1', { branch: 'release' }, 'running', 1) }));
    expect(
      await within(screen.getByTestId('shortcut-Build app from branch')).findByText('$ flutter build apk'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop Build app from branch' })).toBeInTheDocument();

    act(() => b.emit({ type: 'shortcut_run', run: run('sc1', { branch: 'release' }, 'completed', 3) }));
    expect(
      await screen.findByText(/Build app from branch finished: \/Users\/me\/my-app\/build\/app.apk/),
    ).toBeInTheDocument();
    const details = within(screen.getByTestId('shortcut-run'));
    await userEvent.click(details.getByRole('button', { name: 'Show in Finder' }));
    expect(b.calls.find((c) => c.channel === 'shortcuts:reveal')?.req).toEqual({
      path: '/Users/me/my-app/build/app.apk',
    });
  });

  it('builds a shortcut in the editor from the step library', async () => {
    const b = setup([]);
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'shortcuts' }));
    await userEvent.click((await screen.findAllByRole('button', { name: /New shortcut/ }))[0]!);
    await userEvent.click(screen.getByRole('menuitem', { name: /Blank shortcut/ }));
    const editor = screen.getByRole('dialog', { name: 'New shortcut' });
    await userEvent.type(within(editor).getByLabelText('Shortcut name'), 'Copy greeting');
    await userEvent.click(within(editor).getByRole('button', { name: 'Add step' }));
    await userEvent.click(within(editor).getByRole('menuitem', { name: /Copy to clipboard/ }));
    await userEvent.click(within(editor).getByRole('button', { name: 'Add step' }));
    await userEvent.click(within(editor).getByRole('menuitem', { name: /Show notification/ }));
    expect(within(editor).getAllByTestId('step-card')).toHaveLength(2);
    await userEvent.type(within(editor).getByLabelText('Text'), 'Hello!');
    await userEvent.type(within(editor).getByLabelText('Title'), 'Copied');
    // Move the notification above the copy step, then back.
    await userEvent.click(
      within(within(editor).getAllByTestId('step-card')[1]!).getByRole('button', { name: 'Move up' }),
    );
    expect(within(editor).getAllByTestId('step-card')[0]).toHaveTextContent('Show notification');
    await userEvent.click(
      within(within(editor).getAllByTestId('step-card')[0]!).getByRole('button', { name: 'Move down' }),
    );
    await userEvent.click(within(editor).getByRole('button', { name: 'Save shortcut' }));
    await waitFor(() => expect(b.calls.some((c) => c.channel === 'shortcuts:save')).toBe(true));
    const saved = b.calls.find((c) => c.channel === 'shortcuts:save')!.req as {
      shortcut: { name: string; steps: Array<{ type: string; params: Record<string, unknown> }> };
    };
    expect(saved.shortcut.name).toBe('Copy greeting');
    expect(saved.shortcut.steps.map((s) => [s.type, s.params])).toEqual([
      ['copy', { text: 'Hello!' }],
      ['notify', { title: 'Copied', message: '' }],
    ]);
  });

  it('shows pinned shortcuts as run buttons on the dashboard', async () => {
    setup([
      shortcut({ trusted: true, inputs: [] }),
      shortcut({ id: 'sc2', name: 'Not pinned', pinned: false }),
    ]);
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'dashboard' }));
    const pinned = await screen.findByTestId('pinned-shortcuts');
    expect(within(pinned).getByRole('button', { name: 'Run Build app from branch' })).toBeInTheDocument();
    expect(within(pinned).queryByText('Not pinned')).not.toBeInTheDocument();
  });
});

describe('shortcut folder in a blank shortcut', () => {
  it('shows “Works in folder” from the start and new file steps use it', async () => {
    const b = createBridge();
    Object.assign(b.handlers, {
      'shortcuts:list': () => [],
      'shortcuts:runs': () => [],
      'skills:list': () => [],
      'shortcuts:pickFolder': () => '/Users/me/365Days',
    });
    b.install();
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'shortcuts' }));
    await userEvent.click((await screen.findAllByRole('button', { name: /New shortcut/ }))[0]!);
    await userEvent.click(screen.getByRole('menuitem', { name: /Blank shortcut/ }));
    const editor = screen.getByRole('dialog', { name: 'New shortcut' });
    expect(within(editor).getByText('Works in folder (optional)')).toBeInTheDocument();
    await userEvent.click(within(editor).getByRole('button', { name: 'Choose folder…' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Browse…' }));
    expect(await within(editor).findByText('~/365Days')).toBeInTheDocument();
    await userEvent.click(within(editor).getByRole('button', { name: 'Add step' }));
    await userEvent.click(within(editor).getByRole('menuitem', { name: /Run command/ }));
    expect(within(editor).getByText('Shortcut folder (~/365Days)')).toBeInTheDocument();
  });

  it('organises shortcuts in folders and subfolders: browse, search, create, move and drag', async () => {
    try {
      localStorage.clear();
    } catch {
      /* ignore */
    }
    const b = setup([
      shortcut({ id: 'a', name: 'Build APK', category: 'Work/Android' }),
      shortcut({ id: 'i', name: 'Build iOS', category: 'Work/iOS', pinned: false }),
      shortcut({ id: 'w', name: 'Weekly report', category: 'Work', pinned: false }),
      shortcut({ id: 'p', name: 'Plan my day', description: 'Morning plan', pinned: false }),
    ]);
    let folders = ['Home'];
    const items = () => b.handlers['shortcuts:list']!({}) as Shortcut[];
    Object.assign(b.handlers, {
      'shortcuts:folders': () => folders,
      'shortcuts:createFolder': ({ folder }: { folder: string }) => (
        (folders = [...folders, folder]),
        folders
      ),
      'shortcuts:move': ({ id, folder }: { id: string; folder: string }) => ({
        ...items().find((s) => s.id === id)!,
        category: folder || undefined,
      }),
    });
    render(<App />);
    await screen.findByTestId('friday-status');
    act(() => useApp.getState().navigate({ name: 'shortcuts' }));

    const tree = await screen.findByRole('navigation', { name: 'Shortcut folders' });
    // All shortcuts: grouped under folder headings, unfiled last.
    const groups = await screen.findAllByRole('region');
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual([
      'Work',
      'Work/Android',
      'Work/iOS',
      'Not in a folder',
    ]);
    expect(within(tree).getByRole('button', { name: /^Work\s*3$/ })).toBeInTheDocument();
    expect(within(tree).getByRole('button', { name: /^Home$/ })).toBeInTheDocument();

    // Open Work: subfolder cards + its own shortcut.
    await userEvent.click(within(tree).getByRole('button', { name: /^Work\s*3$/ }));
    expect(screen.getByRole('button', { name: 'Open folder Android' })).toHaveTextContent('1 shortcut');
    expect(screen.getByTestId('shortcut-Weekly report')).toBeInTheDocument();
    expect(screen.queryByTestId('shortcut-Build APK')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open folder Android' }));
    expect(
      within(screen.getByRole('list', { name: 'Folder path' })).getByRole('button', { name: 'Android' }),
    ).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('shortcut-Build APK')).toBeInTheDocument();

    // A new shortcut made here is filed here.
    await userEvent.click(screen.getAllByRole('button', { name: /New shortcut/ })[0]!);
    await userEvent.click(screen.getByRole('menuitem', { name: /Blank shortcut/ }));
    expect(screen.getByLabelText('Shortcut folder')).toHaveValue('Work/Android');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Search looks across every folder.
    await userEvent.click(
      within(screen.getByRole('list', { name: 'Folder path' })).getByRole('button', {
        name: 'All shortcuts',
      }),
    );
    await userEvent.type(screen.getByLabelText('Search shortcuts'), 'morning');
    expect(screen.getByTestId('shortcut-Plan my day')).toBeInTheDocument();
    expect(screen.queryByTestId('shortcut-Build APK')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }));

    // Create a folder inline.
    await userEvent.click(within(tree).getByRole('button', { name: 'New folder' }));
    await userEvent.type(within(tree).getByLabelText('Folder name'), 'Personal{Enter}');
    await waitFor(() =>
      expect(b.calls.find((c) => c.channel === 'shortcuts:createFolder')?.req).toEqual({
        folder: 'Personal',
      }),
    );

    // The new folder opens; go back to everything.
    expect(await screen.findByText('This folder is empty')).toBeInTheDocument();
    await userEvent.click(within(tree).getByRole('button', { name: /^All shortcuts/ }));
    // Move from the details panel…
    await userEvent.click(screen.getByTestId('shortcut-Plan my day'));
    await userEvent.selectOptions(screen.getByLabelText('Move to folder'), 'Home');
    await waitFor(() =>
      expect(b.calls.find((c) => c.channel === 'shortcuts:move')?.req).toEqual({ id: 'p', folder: 'Home' }),
    );

    // …or by dragging a tile onto a folder.
    const store: Record<string, string> = {};
    const dataTransfer = {
      setData: (k: string, v: string) => (store[k] = v),
      getData: (k: string) => store[k] ?? '',
      get types() {
        return Object.keys(store);
      },
      effectAllowed: '',
      dropEffect: '',
    };
    fireEvent.dragStart(screen.getByTestId('shortcut-Weekly report').parentElement!, { dataTransfer });
    const target = within(tree).getByRole('button', { name: /^Home/ }).parentElement!;
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    await waitFor(() =>
      expect(b.calls.filter((c) => c.channel === 'shortcuts:move').at(-1)?.req).toEqual({
        id: 'w',
        folder: 'Home',
      }),
    );
  });
});
