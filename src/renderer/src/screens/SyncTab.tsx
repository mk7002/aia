import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CloudDownload, ExternalLink, FolderOpen, RefreshCw, Terminal, TriangleAlert } from 'lucide-react';
import type { SyncStatus } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { Badge, Button, Card, Field, Select, StatusDot, Toggle } from '../components/ui';
import { pickFolder } from '../components/FolderPicker';

const ago = (iso: string | null) => {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};
const inMin = (iso: string | null) => (iso ? Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000)) : null);
const tilde = (p: string | null) => (p ?? '').replace(/^\/Users\/[^/]+/, '~');

/** Keep the loaded chip in sync with Claude Code automatically, and auto-import new claude.ai exports. */
export function SyncTab() {
  const { settings, updateSettings, toast, info, lastSync } = useApp();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const name = (info?.chip.name ?? 'FRIDAY').toUpperCase();
  const cc = settings?.sync.claudeCode;
  const ai = settings?.sync.claudeAi;

  const load = useCallback(async () => setStatus(await call('sync:status')), []);
  useEffect(() => {
    void load();
  }, [load, lastSync, settings]);

  const guard = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(null);
      void load();
    }
  };

  const enableClaudeCode = (on: boolean) =>
    guard('cc-toggle', async () => {
      let dir = cc?.dir;
      if (on && !dir) {
        dir = (await call('import:selectSource', { source: 'claude-code' })) ?? '';
        if (!dir) return;
      }
      await updateSettings({ sync: { claudeCode: { enabled: on, dir } } });
      if (on) await call('sync:run', { source: 'claude-code' });
    });

  const enableClaudeAi = (on: boolean) =>
    guard('ai-toggle', async () => {
      let watchDir = ai?.watchDir;
      if (on && !watchDir) {
        watchDir = (await pickFolder({ title: 'Choose the folder where your Claude exports download (usually Downloads)' })) ?? '';
        if (!watchDir) return;
      }
      await updateSettings({ sync: { claudeAi: { enabled: on, watchDir } } });
      if (on) await call('sync:run', { source: 'claude.ai' });
    });

  if (!settings || !cc || !ai) return null;
  const next = inMin(status?.claudeCode.nextRunAt ?? null);

  return (
    <div className="h-full overflow-y-auto p-8">
      <div className="stagger mx-auto max-w-4xl space-y-6">
        <p className="text-muted">
          Keep <span className="text-fg">{name}</span> up to date with what you do in Claude — no manual exports. New chats are added, chats that continued are refreshed, and nothing is ever duplicated. Sync is per chip: load JARVIS to sync into JARVIS.
        </p>

        <Card
          title={
            <span className="flex items-center gap-2">
              <Terminal className="size-4 text-accent" />
              Claude Code
              {status?.claudeCode.enabled ? <Badge tone="success"><StatusDot tone="success" pulse /> live</Badge> : <Badge>off</Badge>}
            </span>
          }
        >
          <p className="text-[0.88em] text-muted">Reads your Claude Code sessions and project memory notes straight from <span className="font-mono text-fg">~/.claude</span> on this Mac. Only files that changed since the last sync are read. Nothing is sent anywhere.</p>
          <div className="mt-3 space-y-1">
            <Toggle label="Keep in sync automatically" description={cc.dir ? `Folder: ${tilde(cc.dir)}` : 'You’ll be asked to choose ~/.claude (press ⌘⇧. in the picker to show hidden folders).'} checked={cc.enabled && !!cc.dir} disabled={busy === 'cc-toggle'} onChange={(v) => void enableClaudeCode(v)} />
            <Toggle
              label="Propose memories from new chats"
              description={`After each sync, ${name} reads up to 10 finished chats (idle 30+ min) and proposes long-term memories for you to Keep or Discard. Uses ${settings.ai.provider === 'claude-code' ? 'your Claude plan' : 'API'} tokens (~1–4k per chat).`}
              checked={cc.autoPropose}
              disabled={!cc.enabled}
              onChange={(v) => void guard('cc-auto', () => updateSettings({ sync: { claudeCode: { autoPropose: v } } }))}
            />
          </div>
          <div className="mt-3 grid grid-cols-[180px_1fr] items-end gap-4">
            <Field label="Check every">
              <Select value={cc.intervalMinutes} onChange={(e) => void guard('cc-int', () => updateSettings({ sync: { claudeCode: { intervalMinutes: Number(e.target.value) } } }))}>
                {[5, 15, 30, 60, 240].map((m) => (
                  <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}</option>
                ))}
              </Select>
            </Field>
            <div className="flex items-center justify-between gap-3 pb-1.5 text-[0.84em] text-muted">
              <span>
                Last sync {ago(status?.claudeCode.lastRunAt ?? null)} · {status?.claudeCode.trackedSessions ?? 0} sessions tracked
                {status?.claudeCode.enabled && next !== null ? ` · next in ${next} min` : ''}
              </span>
              <span className="flex gap-2">
                {cc.dir && (
                  <Button size="sm" variant="ghost" icon={<FolderOpen className="size-3.5" />} onClick={() => void guard('cc-dir', async () => {
                    const dir = await call('import:selectSource', { source: 'claude-code' });
                    if (dir) await updateSettings({ sync: { claudeCode: { dir } } });
                  })}>
                    Change folder
                  </Button>
                )}
                <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy === 'cc-now'} disabled={!cc.dir} onClick={() => void guard('cc-now', () => call('sync:run', { source: 'claude-code' }))}>
                  Sync now
                </Button>
              </span>
            </div>
          </div>
        </Card>

        <Card
          title={
            <span className="flex items-center gap-2">
              <CloudDownload className="size-4 text-accent" />
              Claude app &amp; claude.ai
              {status?.claudeAi.enabled ? <Badge tone="success"><StatusDot tone="success" pulse /> watching</Badge> : <Badge>off</Badge>}
            </span>
          }
        >
          <p className="text-[0.88em] text-muted">
            Anthropic doesn’t offer an API for reading your claude.ai chat history, so a true live link isn’t possible. The closest thing: {name} watches your Downloads folder and imports every new Claude export the moment it finishes downloading. Just request an export whenever you want to sync — no picking files.
          </p>
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-[0.86em] text-muted">
            <li>Turn on watching below (choose your Downloads folder).</li>
            <li>In Claude: <span className="text-fg">Settings → Privacy → Export data</span>, then download the zip from the email.</li>
            <li>{name} picks it up within a minute and tells you what was added.</li>
          </ol>
          <div className="mt-3 space-y-1">
            <Toggle label="Watch for new Claude exports" description={ai.watchDir ? `Watching: ${tilde(ai.watchDir)}` : 'You’ll be asked to choose the folder (usually Downloads).'} checked={ai.enabled && !!ai.watchDir} disabled={busy === 'ai-toggle'} onChange={(v) => void enableClaudeAi(v)} />
          </div>
          <div className="mt-3 flex items-center justify-between gap-3 text-[0.84em] text-muted">
            <span>{status?.claudeAi.lastFile ? `Last export: ${status.claudeAi.lastFile} · ${ago(status.claudeAi.lastImportAt)}` : 'No export imported yet.'}</span>
            <span className="flex gap-2">
              <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => void call('app:openExternal', { url: 'https://claude.ai/settings/data-privacy-controls' })}>
                Request export
              </Button>
              <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={busy === 'ai-now'} disabled={!ai.watchDir} onClick={() => void guard('ai-now', () => call('sync:run', { source: 'claude.ai' }))}>
                Check now
              </Button>
            </span>
          </div>
        </Card>

        <Card title="Sync activity">
          {!status?.history.length ? (
            <p className="text-[0.86em] text-faint">Nothing synced yet.</p>
          ) : (
            <ul className="divide-y divide-line" data-testid="sync-history">
              {status.history.slice(0, 12).map((r, i) => (
                <li key={`${r.at}-${i}`} className="flex items-center gap-3 py-2 text-[0.86em]">
                  {r.error ? <TriangleAlert className="size-4 shrink-0 text-danger" /> : <CheckCircle2 className="size-4 shrink-0 text-success" />}
                  <span className="w-24 shrink-0 text-muted">{r.source === 'claude-code' ? 'Claude Code' : 'Claude export'}</span>
                  <span className="min-w-0 flex-1 truncate text-fg">
                    {r.error ? r.error : r.imported || r.updated || r.docs ? `${r.imported} new · ${r.updated} updated${r.docs ? ` · ${r.docs} notes` : ''}${r.file ? ` — ${r.file}` : ''}` : 'Up to date'}
                  </span>
                  <span className="shrink-0 text-faint">{r.trigger === 'auto' ? 'auto' : 'manual'} · {ago(r.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
