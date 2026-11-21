// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/src/App';
import { useApp } from '../../src/renderer/src/state/store';
import type { ImportPreview, MemoryEntry, Settings, SyncStatus } from '../../src/shared/types';
import { createBridge, now, type FakeBridge } from './fakeBridge';

const initial = useApp.getState();
beforeEach(() => {
  Element.prototype.scrollTo = function scrollTo() {};
  useApp.setState({ ...initial, route: { name: 'chat', conversationId: null }, conversations: [], messages: {}, live: {}, runErrors: {}, approvals: [], toasts: [], importProgress: null }, true);
});
afterEach(() => cleanup());

const mem = (id: string, content: string, status: MemoryEntry['status']): MemoryEntry => ({ id, kind: 'preference', content, scope: 'global', projectId: null, source: 'MEMORY.md', status, supersededBy: null, createdAt: now(), updatedAt: now(), lastUsedAt: null, useCount: 0 });

async function openMemory(b: FakeBridge) {
  b.install();
  render(<App />);
  await screen.findByTestId('friday-status');
  await userEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Memory$/ }));
}

describe('import from Claude', () => {
  it('previews a claude.ai export, imports it and starts distillation with progress', async () => {
    const b = createBridge();
    const status = { pendingDistill: 0, running: false, imported: 0 };
    const preview: ImportPreview = { source: 'claude.ai', conversations: 42, messages: 900, alreadyImported: 0, docs: 3, docTitles: ['claude-ai/projects/Ferrite/README.md'], firstDate: '2026-09-01T00:00:00Z', lastDate: '2026-11-01T00:00:00Z', warnings: [], estimatedDistillTokensPerConversation: 3000 };
    Object.assign(b.handlers, {
      'import:status': () => status,
      'import:selectSource': () => '/Users/me/Downloads/claude-export.zip',
      'import:preview': () => preview,
      'import:run': () => {
        Object.assign(status, { pendingDistill: 42, imported: 42 });
        return { importedConversations: 42, duplicateConversations: 0, docsWritten: 3, warnings: [], pendingDistill: 42 };
      },
      'import:distill': () => ({ started: true }),
      'import:cancel': () => undefined,
    });
    await openMemory(b);
    await userEvent.click(await screen.findByRole('button', { name: 'Import from Claude' }));
    await userEvent.click(await screen.findByRole('button', { name: /Choose Claude export/ }));
    expect(await screen.findByText('Ready to import')).toBeInTheDocument();
    expect(screen.getByText('42')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Import into FRIDAY/ }));
    await waitFor(() => expect(b.calls.find((c) => c.channel === 'import:run')?.req).toMatchObject({ source: 'claude.ai', path: '/Users/me/Downloads/claude-export.zip', conversations: true, knowledge: true }));
    expect((await screen.findAllByText(/Imported 42 conversations and 3 knowledge notes/)).length).toBeGreaterThan(0);
    expect(await screen.findByText(/42 not yet distilled/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Propose memories/ }));
    expect(b.calls.find((c) => c.channel === 'import:distill')?.req).toEqual({ limit: 25 });
    status.running = true;
    act(() => b.emit({ type: 'import_progress', done: 3, total: 25, proposed: 7, failed: 0, current: 'Setting up my monorepo', finished: false }));
    expect(await screen.findByText(/Reading: Setting up my monorepo/)).toBeInTheDocument();
    expect(screen.getByText('3/25 · 7 proposed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(b.calls.some((c) => c.channel === 'import:cancel')).toBe(true);
  });

  it('lets the user keep or discard proposed memories', async () => {
    const b = createBridge();
    let list = [mem('m1', 'Prefers pnpm over npm.', 'pending_approval'), mem('m2', 'Works on ferrite.', 'pending_approval'), mem('m3', 'Uses zsh.', 'active')];
    Object.assign(b.handlers, {
      'memory:list': () => list,
      'memory:approve': ({ id }: { id: string }) => {
        list = list.map((m) => (m.id === id ? { ...m, status: 'active' as const } : m));
        return list.find((m) => m.id === id);
      },
      'memory:delete': ({ id }: { id: string }) => {
        list = list.filter((m) => m.id !== id);
      },
    });
    await openMemory(b);
    expect(await screen.findByText(/2 proposed memories are waiting/)).toBeInTheDocument();
    const row = screen.getByText('Prefers pnpm over npm.').closest('li, div[class*="rounded"]') as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(screen.queryByText(/2 proposed memories/)).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByText('Works on ferrite.')).not.toBeInTheDocument());
    expect(b.calls.filter((c) => c.channel === 'memory:approve').map((c) => c.req)).toEqual([{ id: 'm1' }]);
    expect(b.calls.filter((c) => c.channel === 'memory:delete').map((c) => c.req)).toEqual([{ id: 'm2' }]);
  });
});

describe('live sync tab', () => {
  it('turns on Claude Code sync via the picker, syncs, and shows activity and toasts', async () => {
    const b = createBridge();
    let settings = structuredClone((await b.handlers['settings:get']!(undefined)) as Settings);
    const status: SyncStatus = { running: false, claudeCode: { enabled: false, dir: null, lastRunAt: null, nextRunAt: null, trackedSessions: 0 }, claudeAi: { enabled: false, watchDir: null, lastImportAt: null, lastFile: null }, history: [] };
    Object.assign(b.handlers, {
      'settings:get': () => settings,
      'settings:update': (p: { sync?: { claudeCode?: object; claudeAi?: object } }) => {
        settings = { ...settings, sync: { claudeCode: { ...settings.sync.claudeCode, ...p.sync?.claudeCode }, claudeAi: { ...settings.sync.claudeAi, ...p.sync?.claudeAi } } };
        return settings;
      },
      'import:selectSource': () => '/Users/me/.claude',
      'sync:status': () => status,
      'sync:run': () => {
        Object.assign(status.claudeCode, { enabled: true, dir: '/Users/me/.claude', lastRunAt: now(), nextRunAt: new Date(Date.now() + 15 * 60000).toISOString(), trackedSessions: 14 });
        status.history = [{ source: 'claude-code', trigger: 'manual', at: now(), imported: 14, updated: 0, docs: 4, file: null, error: null }];
        return status;
      },
    });
    await openMemory(b);
    await userEvent.click(await screen.findByRole('button', { name: 'Live sync' }));
    expect(await screen.findByText(/doesn’t offer an API/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('switch', { name: /Keep in sync automatically/ }));
    await waitFor(() => expect(b.calls.find((c) => c.channel === 'sync:run')?.req).toEqual({ source: 'claude-code' }));
    expect(b.calls.find((c) => c.channel === 'settings:update')?.req).toEqual({ sync: { claudeCode: { enabled: true, dir: '/Users/me/.claude' } } });
    expect(await screen.findByText(/14 sessions tracked/)).toBeInTheDocument();
    expect(within(screen.getByTestId('sync-history')).getByText(/14 new · 0 updated · 4 notes/)).toBeInTheDocument();
    expect(screen.getByText(/Folder: ~\/.claude/)).toBeInTheDocument();

    act(() => b.emit({ type: 'sync_completed', run: { source: 'claude.ai', trigger: 'auto', at: now(), imported: 3, updated: 2, docs: 0, file: 'data.zip', error: null } }));
    expect(await screen.findByText(/Claude export synced: 3 new, 2 updated conversations/)).toBeInTheDocument();
  });
});
