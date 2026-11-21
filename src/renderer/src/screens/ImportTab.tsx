import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, FolderOpen, History, Sparkles, Square, Terminal } from 'lucide-react';
import type { ImportPreview, ImportResult } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { Button, Card, cx, Field, Input, Toggle } from '../components/ui';
import { compact } from './UsageScreen';

type Source = 'claude.ai' | 'claude-code';
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/** Bring history from Claude (the app/website export, or Claude Code on this Mac) into the loaded chip. */
export function ImportTab({ onReview }: { onReview: () => void }) {
  const { toast, info, settings, importProgress } = useApp();
  const name = (info?.chip.name ?? 'FRIDAY').toUpperCase();
  const [picked, setPicked] = useState<{ source: Source; path: string } | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [opts, setOpts] = useState({ conversations: true, knowledge: true });
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [status, setStatus] = useState<{ pendingDistill: number; running: boolean; imported: number } | null>(null);
  const [limit, setLimit] = useState(25);

  const loadStatus = useCallback(async () => {
    setStatus(await call('import:status'));
  }, []);
  useEffect(() => {
    void loadStatus();
  }, [loadStatus, importProgress?.finished]);

  const choose = async (source: Source) => {
    const path = await call('import:selectSource', { source });
    if (!path) return;
    setBusy('preview');
    setResult(null);
    setPreview(null);
    try {
      setPicked({ source, path });
      setPreview(await call('import:preview', { source, path }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
      setPicked(null);
    } finally {
      setBusy(null);
    }
  };

  const run = async () => {
    if (!picked) return;
    setBusy('import');
    try {
      const r = await call('import:run', { source: picked.source, path: picked.path, ...opts });
      setResult(r);
      setPreview(null);
      await loadStatus();
      toast(`Imported ${r.importedConversations} conversations and ${r.docsWritten} knowledge notes into ${name}.`, 'success');
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const batch = Math.max(1, Math.min(limit, status?.pendingDistill || 1));
  const running = status?.running || (importProgress && !importProgress.finished);
  const perConv = preview?.estimatedDistillTokensPerConversation || 3500;
  const subscription = settings?.ai.provider === 'claude-code';

  return (
    <div className="h-full overflow-y-auto p-8">
      <div className="stagger mx-auto max-w-4xl space-y-6">
        <p className="text-muted">
          Bring what you’ve already done with Claude into <span className="text-fg">{name}</span>. Old chats become searchable history ({name} can find them with “search my previous conversations”); Claude Projects and Claude Code memory notes become knowledge files. Then let {name} propose long-term memories from that history — you approve each one.
        </p>

        <div className="grid grid-cols-2 gap-5">
          <Card title={<span className="flex items-center gap-2"><Download className="size-4 text-accent" />Claude app or claude.ai</span>}>
            <ol className="mb-4 list-decimal space-y-1 pl-5 text-[0.86em] text-muted">
              <li>In Claude: <span className="text-fg">Settings → Privacy → Export data</span>.</li>
              <li>Claude emails you a download link — download the <span className="font-mono">.zip</span> (it can take a few minutes to arrive).</li>
              <li>Choose that .zip here (no need to unzip).</li>
            </ol>
            <Button icon={<FolderOpen className="size-3.5" />} loading={busy === 'preview' && picked?.source === 'claude.ai'} onClick={() => void choose('claude.ai')}>
              Choose Claude export…
            </Button>
          </Card>
          <Card title={<span className="flex items-center gap-2"><Terminal className="size-4 text-accent" />Claude Code on this Mac</span>}>
            <p className="mb-4 text-[0.86em] text-muted">
              Your Claude Code sessions and the memory notes it keeps per project live in <span className="font-mono text-fg">~/.claude</span>. Choose that folder (the picker opens there; press ⌘⇧. to show hidden folders).
            </p>
            <Button icon={<FolderOpen className="size-3.5" />} loading={busy === 'preview' && picked?.source === 'claude-code'} onClick={() => void choose('claude-code')}>
              Choose ~/.claude…
            </Button>
          </Card>
        </div>

        {preview && picked && (
          <Card title="Ready to import" className="anim-rise">
            <p className="truncate font-mono text-[0.8em] text-faint">{picked.path}</p>
            <div className="mt-3 grid grid-cols-4 gap-3 text-center">
              {[
                ['Conversations', preview.conversations],
                ['Messages', preview.messages],
                ['Knowledge notes', preview.docs],
                ['Already imported', preview.alreadyImported],
              ].map(([l, v]) => (
                <div key={l as string} className="rounded-lg border border-line bg-surface-2/60 p-3">
                  <div className="text-[1.4em] font-semibold tabular-nums text-fg">{v}</div>
                  <div className="hud-label">{l}</div>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[0.84em] text-muted">
              From {day(preview.firstDate)} to {day(preview.lastDate)}. Secrets that look like API keys or tokens are redacted on the way in. Importing again never duplicates anything.
            </p>
            {preview.docTitles.length > 0 && <p className="mt-1 truncate text-[0.78em] text-faint">Notes: {preview.docTitles.join(' · ')}</p>}
            {preview.warnings.map((w) => <p key={w} className="mt-1 text-[0.8em] text-warning">{w}</p>)}
            <div className="mt-3 space-y-1">
              <Toggle label="Conversations → searchable history" checked={opts.conversations} onChange={(v) => setOpts({ ...opts, conversations: v })} />
              <Toggle label="Projects & memory notes → knowledge files" checked={opts.knowledge} onChange={(v) => setOpts({ ...opts, knowledge: v })} />
            </div>
            <div className="mt-3 flex gap-2">
              <Button variant="primary" loading={busy === 'import'} disabled={!opts.conversations && !opts.knowledge} onClick={() => void run()}>
                Import into {name}
              </Button>
              <Button variant="ghost" onClick={() => (setPreview(null), setPicked(null))}>Cancel</Button>
            </div>
          </Card>
        )}

        {result && (
          <div className="anim-rise flex items-center gap-3 rounded-xl border border-success/30 bg-success/[0.06] p-4 text-[0.9em]">
            <CheckCircle2 className="size-5 text-success" />
            <span className="text-fg">
              Imported {result.importedConversations} conversation{result.importedConversations === 1 ? '' : 's'}
              {result.duplicateConversations ? ` (${result.duplicateConversations} were already here)` : ''} and {result.docsWritten} knowledge note{result.docsWritten === 1 ? '' : 's'}.
            </span>
          </div>
        )}

        <Card title={<span className="flex items-center gap-2"><Sparkles className="size-4 text-accent" />Distill long-term memories</span>}>
          <p className="text-[0.88em] text-muted">
            {name} reads imported conversations (newest first) and <span className="text-fg">proposes</span> durable facts — your preferences, stack, projects, decisions. Nothing is saved until you approve it in the Memories tab. Secrets and sensitive personal details are excluded.
          </p>
          <div className="mt-3 flex items-center gap-2 text-[0.86em] text-muted">
            <History className="size-4" />
            {status ? `${status.imported} imported conversation${status.imported === 1 ? '' : 's'} · ${status.pendingDistill} not yet distilled` : '…'}
          </div>
          {status && status.pendingDistill > 0 && !running && (
            <div className="mt-4 grid grid-cols-[180px_1fr] items-end gap-4">
              <Field label="Conversations to read">
                <Input type="number" min={1} max={status.pendingDistill} value={batch} onChange={(e) => setLimit(Math.max(1, Math.min(status.pendingDistill, Number(e.target.value) || 1)))} />
              </Field>
              <p className="pb-2 text-[0.8em] text-faint">
                About {compact(batch * perConv)} input tokens {subscription ? 'of your Claude plan’s usage' : 'billed to your API key'} (≈{compact(perConv)} per conversation, at low effort). Start small; you can run it again for older ones.
              </p>
            </div>
          )}
          {running && importProgress && (
            <div className="mt-4">
              <div className="mb-1 flex justify-between text-[0.8em] text-muted">
                <span className="truncate">Reading: {importProgress.current ?? '…'}</span>
                <span className="tabular-nums">{importProgress.done}/{importProgress.total} · {importProgress.proposed} proposed</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
                <div className="shimmer h-full bg-accent transition-[width] duration-500" style={{ width: `${(importProgress.done / Math.max(1, importProgress.total)) * 100}%` }} />
              </div>
            </div>
          )}
          <div className="mt-4 flex gap-2">
            {running ? (
              <Button variant="danger" icon={<Square className="size-3 fill-current" />} onClick={() => void call('import:cancel')}>Stop</Button>
            ) : (
              <Button
                variant="primary"
                icon={<Sparkles className="size-3.5" />}
                disabled={!status?.pendingDistill}
                onClick={async () => {
                  try {
                    await call('import:distill', { limit: batch });
                    useApp.setState({ importProgress: { type: 'import_progress', done: 0, total: batch, proposed: 0, failed: 0, current: null, finished: false } });
                  } catch (e) {
                    toast(errorInfo(e).message, 'error');
                  }
                }}
              >
                Propose memories
              </Button>
            )}
            <Button variant="ghost" onClick={onReview} className={cx(!importProgress?.proposed && 'hidden')}>Review proposals →</Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
