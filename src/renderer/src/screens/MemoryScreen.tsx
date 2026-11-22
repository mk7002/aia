import { useCallback, useEffect, useState } from 'react';
import { ai } from '../lib/assistant';
import { Archive, Brain, Check, FileText, FolderOpen, Lock, Pencil, Plus, RefreshCw, Save, Trash2, Upload, Wand2, X } from 'lucide-react';
import type { AutoBackupStatus, BackupValidation, BrainFile, KnowledgeHit, MemoryEntry, MemoryKind } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { bytes, dateTime, timeAgo } from '../lib/format';
import { Badge, Button, Card, cx, EmptyState, Field, IconButton, Input, Modal, PageHeader, Select, Spinner, Textarea } from '../components/ui';
import { ImportTab } from './ImportTab';
import { SyncTab } from './SyncTab';
import { pickFolder } from '../components/FolderPicker';

const KINDS: MemoryKind[] = ['preference', 'convention', 'decision', 'command', 'fact', 'context'];
type Tab = 'memories' | 'files' | 'import' | 'sync' | 'backup';

export function MemoryScreen() {
  const [tab, setTab] = useState<Tab>('memories');
  const { toast } = useApp();
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Memory"
        subtitle="Long-term memory lives in Markdown files under brain/ — readable, editable and portable. SQLite only indexes it."
        actions={
          <>
            <Button
              size="sm"
              icon={<RefreshCw className="size-3.5" />}
              onClick={async () => {
                const r = await call('memory:reindex');
                toast(`Re-indexed ${r.indexed} entries and sections`, 'success');
              }}
            >
              Re-index
            </Button>
            <Button
              size="sm"
              icon={<Wand2 className="size-3.5" />}
              onClick={async () => {
                try {
                  const r = await call('memory:consolidate');
                  toast(r.summary, 'info');
                } catch (e) {
                  toast(errorInfo(e).message, 'error');
                }
              }}
            >
              Consolidate
            </Button>
          </>
        }
      />
      <div className="flex gap-1 border-b border-line px-8">
        {(['memories', 'files', 'import', 'sync', 'backup'] as Tab[]).map((t) => (
          <button type="button" key={t} onClick={() => setTab(t)} className={cx('-mb-px border-b-2 px-3 py-2.5 text-[0.9em] capitalize', tab === t ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg')}>
            {t === 'files' ? 'Brain files' : t === 'backup' ? 'Backup & restore' : t === 'import' ? 'Import from Claude' : t === 'sync' ? 'Live sync' : 'Memories'}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === 'memories' && <MemoriesTab />}
        {tab === 'files' && <FilesTab />}
        {tab === 'import' && <ImportTab onReview={() => setTab('memories')} />}
        {tab === 'sync' && <SyncTab />}
        {tab === 'backup' && <BackupTab />}
      </div>
    </div>
  );
}

function MemoriesTab() {
  const { toast } = useApp();
  const [entries, setEntries] = useState<MemoryEntry[] | null>(null);
  const [search, setSearch] = useState('');
  const [showSuperseded, setShowSuperseded] = useState(false);
  const [hits, setHits] = useState<KnowledgeHit[]>([]);
  const [editing, setEditing] = useState<MemoryEntry | null>(null);
  const [draft, setDraft] = useState({ content: '', kind: 'preference' as MemoryKind });
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setEntries(await call('memory:list', { includeSuperseded: showSuperseded, search: search || undefined }));
    setHits(search.trim().length > 1 ? (await call('memory:search', { query: search, limit: 12 })).filter((h) => h.sourceType !== 'memory') : []);
  }, [search, showSuperseded]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 200);
    return () => clearTimeout(t);
  }, [load]);

  const save = async () => {
    try {
      if (editing) await call('memory:update', { id: editing.id, content: draft.content, kind: draft.kind });
      else {
        const r = await call('memory:save', { content: draft.content, kind: draft.kind });
        if (r.conflicts.length) toast(`Saved. Similar existing memory: “${r.conflicts[0]!.existing.content}”. Edit or delete it if it is outdated.`, 'info');
      }
      setEditing(null);
      setAdding(false);
      await load();
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 px-8 py-4">
        <Input placeholder="Search memories, daily notes, project knowledge…" value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-xl" aria-label="Search memory" />
        <label className="flex items-center gap-1.5 text-[0.86em] text-muted">
          <input type="checkbox" checked={showSuperseded} onChange={(e) => setShowSuperseded(e.target.checked)} /> Show superseded
        </label>
        <Button
          variant="primary"
          size="sm"
          className="ml-auto"
          icon={<Plus className="size-3.5" />}
          onClick={() => {
            setDraft({ content: '', kind: 'preference' });
            setEditing(null);
            setAdding(true);
          }}
        >
          Add memory
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-8">
        {entries && entries.some((m) => m.status === 'pending_approval') && (
          <div className="mb-4 flex items-center gap-3 rounded-xl border border-warning/30 bg-warning/[0.06] px-4 py-3 text-[0.88em]">
            <span className="flex-1 text-fg">{entries.filter((m) => m.status === 'pending_approval').length} proposed memories are waiting for your review — keep what’s right, discard the rest.</span>
            <Button
              size="sm"
              onClick={async () => {
                for (const m of entries.filter((x) => x.status === 'pending_approval')) await call('memory:approve', { id: m.id });
                await load();
              }}
            >
              Keep all
            </Button>
          </div>
        )}
        {!entries ? (
          <Spinner />
        ) : entries.length === 0 && hits.length === 0 ? (
          <EmptyState icon={<Brain className="size-5" />} title={search ? 'Nothing matches' : 'No long-term memories yet'}>
            Tell {ai()} “remember that…”, add one here, or edit brain/MEMORY.md directly. {ai()} saves only durable, high-value facts — not every sentence.
          </EmptyState>
        ) : (
          <div className="space-y-6">
            {entries.length > 0 && (
              <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
                {entries.map((m) => (
                  <li key={m.id} className={cx('group flex items-start gap-3 px-4 py-3', m.status === 'superseded' && 'opacity-55')}>
                    <Badge tone={m.kind === 'preference' || m.kind === 'convention' ? 'accent' : 'neutral'}>{m.kind}</Badge>
                    <div className="min-w-0 flex-1">
                      <p className={cx('text-fg', m.status === 'superseded' && 'line-through')}>{m.content}</p>
                      <p className="mt-1 text-[0.76em] text-faint">
                        {m.scope === 'project' ? 'project · ' : ''}
                        <span className="font-mono">{m.source}</span> · created {dateTime(m.createdAt)} · updated {timeAgo(m.updatedAt)}
                        {m.useCount > 0 && ` · used ${m.useCount}× (last ${timeAgo(m.lastUsedAt)})`}
                        {m.status === 'superseded' && ' · superseded'}
                      </p>
                    </div>
                    {m.status === 'pending_approval' && (
                      <span className="flex items-center gap-1.5">
                        <Badge tone="warning">proposed</Badge>
                        <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} onClick={async () => (await call('memory:approve', { id: m.id }), void load())}>
                          Keep
                        </Button>
                        <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} onClick={async () => (await call('memory:delete', { id: m.id }), void load())}>
                          Discard
                        </Button>
                      </span>
                    )}
                    <div className="flex opacity-0 transition-opacity group-hover:opacity-100">
                      {m.status !== 'superseded' && (
                        <IconButton
                          label="Edit memory"
                          onClick={() => {
                            setEditing(m);
                            setDraft({ content: m.content, kind: m.kind });
                            setAdding(true);
                          }}
                        >
                          <Pencil className="size-3.5" />
                        </IconButton>
                      )}
                      <IconButton
                        label="Delete memory"
                        onClick={async () => {
                          await call('memory:delete', { id: m.id });
                          await load();
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </IconButton>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {hits.length > 0 && (
              <Card title="Matches in notes and knowledge">
                <ul className="space-y-3">
                  {hits.map((h) => (
                    <li key={h.id}>
                      <div className="flex items-center gap-2 text-[0.8em]">
                        <Badge>{h.sourceType}</Badge>
                        <span className="font-mono text-faint">{h.path}</span>
                      </div>
                      <p className="mt-1 line-clamp-3 text-[0.88em] text-muted">{h.snippet}</p>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        )}
      </div>

      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title={editing ? 'Edit memory' : 'Add memory'}
        footer={
          <>
            <Button onClick={() => setAdding(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void save()} disabled={!draft.content.trim()}>
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Memory" hint="One concise, durable fact. Never store secrets — they are rejected.">
            <Textarea rows={3} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} autoFocus />
          </Field>
          <Field label="Kind">
            <Select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as MemoryKind })}>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Modal>
    </div>
  );
}

function FilesTab() {
  const { toast } = useApp();
  const [files, setFiles] = useState<BrainFile[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [original, setOriginal] = useState('');
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => setFiles(await call('memory:listFiles')), []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!selected) return;
    void call('memory:readFile', { path: selected }).then((r) => {
      setContent(r.content);
      setOriginal(r.content);
      setEditing(false);
    });
  }, [selected]);

  const groups: Array<[string, BrainFile[]]> = [
    ['Core', files.filter((f) => f.category === 'core')],
    ['Daily notes', files.filter((f) => f.category === 'daily')],
    ['Project knowledge', files.filter((f) => f.category === 'project')],
    ['Knowledge', files.filter((f) => f.category === 'knowledge')],
  ];
  const file = files.find((f) => f.path === selected);

  return (
    <div className="flex h-full">
      <div className="w-72 shrink-0 overflow-y-auto border-r border-line p-3">
        {groups.map(([label, list]) => (
          <div key={label} className="mb-4">
            <h4 className="px-2 pb-1 text-[0.72em] font-semibold uppercase tracking-wider text-faint">{label}</h4>
            {list.length === 0 && <p className="px-2 text-[0.8em] text-faint">None</p>}
            {list.map((f) => (
              <button type="button" key={f.path} onClick={() => setSelected(f.path)} className={cx('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[0.86em]', selected === f.path ? 'bg-surface-3 text-fg' : 'text-muted hover:bg-surface-2')}>
                <FileText className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{f.category === 'core' || f.category === 'daily' ? f.name : f.path.replace(/^(projects|knowledge)\//, '')}</span>
                {f.protected && <Lock className="size-3 text-faint" />}
              </button>
            ))}
          </div>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {!file ? (
          <EmptyState icon={<FileText className="size-5" />} title="Select a file">SOUL.md defines {ai()}’s personality, AGENTS.md its operating rules, USER.md your context, MEMORY.md long-term memory. Daily notes and project knowledge are written as work happens.</EmptyState>
        ) : (
          <>
            <div className="flex items-center gap-3 border-b border-line px-6 py-3">
              <span className="font-mono text-[0.88em] text-fg">brain/{file.path}</span>
              <span className="text-[0.78em] text-faint">{bytes(file.size)} · updated {timeAgo(file.updatedAt)}</span>
              {file.protected && <Badge tone="warning">core instructions — {ai()} must ask before changing</Badge>}
              <div className="ml-auto flex gap-2">
                {editing ? (
                  <>
                    <Button size="sm" icon={<X className="size-3.5" />} onClick={() => (setContent(original), setEditing(false))}>
                      Discard
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Save className="size-3.5" />}
                      disabled={content === original}
                      onClick={async () => {
                        try {
                          await call('memory:writeFile', { path: file.path, content });
                          setOriginal(content);
                          setEditing(false);
                          toast('Saved. The previous version was backed up to brain/backups/.', 'success');
                          await load();
                        } catch (e) {
                          toast(errorInfo(e).message, 'error');
                        }
                      }}
                    >
                      Save
                    </Button>
                  </>
                ) : (
                  <Button size="sm" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(true)}>
                    Edit
                  </Button>
                )}
              </div>
            </div>
            <textarea
              value={content}
              readOnly={!editing}
              onChange={(e) => setContent(e.target.value)}
              aria-label={`Contents of ${file.path}`}
              spellCheck={editing}
              className={cx('min-h-0 flex-1 resize-none bg-bg p-6 font-mono text-[0.86em] leading-relaxed text-fg focus:outline-none', !editing && 'text-muted')}
            />
          </>
        )}
      </div>
    </div>
  );
}

function AutoBackupCard() {
  const { settings, updateSettings, toast } = useApp();
  const [status, setStatus] = useState<AutoBackupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => setStatus(await call('backup:autoStatus')), []);
  useEffect(() => {
    void load();
  }, [load, settings?.backup]);
  if (!settings) return null;
  const b = settings.backup;
  const save = async (patch: Partial<typeof b>) => {
    try {
      await updateSettings({ backup: patch });
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };
  return (
    <Card title="Automatic backups" className="col-span-2" actions={status?.enabled ? <Badge tone="success">on</Badge> : <Badge>off</Badge>}>
      <p className="mb-4 text-[0.88em] text-muted">
        FRIDAY writes a verified full backup to a folder outside its data folder — ideal targets are iCloud Drive or an external disk. If this Mac or the app fails, restore the latest archive on any Mac (Memory → Backup & restore → Restore).
      </p>
      <div className="grid grid-cols-[1fr_180px_140px] items-end gap-4">
        <Field label="Backup folder">
          <Button
            className="w-full justify-start"
            icon={<FolderOpen className="size-4" />}
            onClick={async () => {
              const dir = await pickFolder({ title: 'Choose a folder for automatic FRIDAY backups' });
              if (dir) await save({ autoBackupDir: dir });
            }}
          >
            <span className="truncate font-mono text-[0.86em]">{b.autoBackupDir || 'Choose folder…'}</span>
          </Button>
        </Field>
        <Field label="Frequency">
          <Select value={b.frequency} onChange={(e) => void save({ frequency: e.target.value as typeof b.frequency })}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="off">Off</option>
          </Select>
        </Field>
        <Field label="Keep">
          <Select value={String(b.keep)} onChange={(e) => void save({ keep: Number(e.target.value) })}>
            {[3, 5, 10, 20, 30, 60].map((n) => (
              <option key={n} value={n}>
                {n} backups
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {status && (
        <div className="mt-4 flex items-start justify-between gap-4 rounded-lg border border-line bg-surface-2 p-3 text-[0.85em]">
          <div className="space-y-1">
            <p className="text-fg">
              Last backup: {status.lastBackupAt ? `${dateTime(status.lastBackupAt)} (${timeAgo(status.lastBackupAt)})` : 'never'}
            </p>
            {status.enabled && status.nextDueAt && <p className="text-muted">Next: {new Date(status.nextDueAt).getTime() <= Date.now() ? 'within the hour' : dateTime(status.nextDueAt)}</p>}
            {status.lastError && <p className="text-danger">Last attempt failed: {status.lastError}</p>}
            {status.backups.length > 0 && (
              <p className="text-faint">
                {status.backups.length} archive{status.backups.length > 1 ? 's' : ''} in the folder · newest {bytes(status.backups[0]!.bytes)}
              </p>
            )}
          </div>
          <Button
            size="sm"
            loading={busy}
            disabled={!b.autoBackupDir}
            onClick={async () => {
              setBusy(true);
              try {
                setStatus(await call('backup:runAuto'));
                toast('Backup written and verified.', 'success');
              } catch (e) {
                toast(errorInfo(e).message, 'error');
                await load();
              } finally {
                setBusy(false);
              }
            }}
          >
            Back up now
          </Button>
        </div>
      )}
    </Card>
  );
}

function BackupTab() {
  const { toast, info } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [archive, setArchive] = useState<string | null>(null);
  const [validation, setValidation] = useState<BackupValidation | null>(null);
  const [confirm, setConfirm] = useState(false);

  const create = async (scope: 'full' | 'memory') => {
    setBusy(scope);
    try {
      const r = await call('backup:create', { scope });
      toast(`Backup written to ${r.path} (${bytes(r.bytes)})`, 'success');
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-8">
      <div className="mx-auto grid max-w-4xl grid-cols-2 gap-6">
        <AutoBackupCard />
        <Card title="Export">
          <p className="mb-4 text-[0.88em] text-muted">Archives never contain API keys — credentials live in the macOS Keychain, outside the data directory. Archives are written to <span className="break-all font-mono">{info?.dataDir}/exports/backups</span>.</p>
          <div className="space-y-2">
            <Button className="h-auto w-full justify-start whitespace-normal py-2 text-left" icon={<Archive className="size-4 shrink-0" />} loading={busy === 'full'} onClick={() => void create('full')}>
              Full backup — memory, settings, conversations, tasks (SQLite)
            </Button>
            <Button className="h-auto w-full justify-start whitespace-normal py-2 text-left" icon={<Brain className="size-4 shrink-0" />} loading={busy === 'memory'} onClick={() => void create('memory')}>
              Memory export — brain/ Markdown and non-secret settings
            </Button>
          </div>
        </Card>
        <Card title="Restore">
          <p className="mb-4 text-[0.88em] text-muted">Restoring replaces the current memory (and, for full backups, the database). A safety backup of the current state is created first.</p>
          <Button
            icon={<Upload className="size-4" />}
            loading={busy === 'select'}
            onClick={async () => {
              setBusy('select');
              try {
                const f = await call('backup:selectArchive');
                setArchive(f);
                setValidation(f ? await call('backup:validate', { path: f }) : null);
              } finally {
                setBusy(null);
              }
            }}
          >
            Choose archive…
          </Button>
          {archive && validation && (
            <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3 text-[0.85em]">
              <p className="truncate font-mono text-muted">{archive}</p>
              {validation.valid ? (
                <p className="mt-2 flex items-center gap-1.5 text-success">
                  <Check className="size-4" /> Valid {validation.manifest?.scope} backup from {dateTime(validation.manifest?.createdAt)} ({validation.manifest?.files.length} files, checksums verified)
                </p>
              ) : (
                <ul className="mt-2 list-disc pl-5 text-danger">
                  {validation.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
              <Button className="mt-3" variant="danger" size="sm" disabled={!validation.valid} onClick={() => setConfirm(true)}>
                Restore this backup
              </Button>
            </div>
          )}
        </Card>
        <Card title="Moving to a new Mac" className="col-span-2">
          <ol className="list-decimal space-y-1 pl-5 text-[0.88em] text-muted">
            <li>Create a full backup here — or rely on automatic backups in iCloud Drive / an external disk, or copy the whole data folder.</li>
            <li>Install FRIDAY on the new Mac and launch it once.</li>
            <li>Memory → Backup & restore → Choose archive → Restore.</li>
            <li>Sign in again: install Claude Code and run <span className="font-mono">claude</span> (subscription), or re-enter your API key in Settings → AI. Credentials are intentionally never exported.</li>
            <li>Re-add project directories if their paths changed, and install toolchains (Flutter, Xcode, Android SDK…) — they are not part of FRIDAY’s data.</li>
          </ol>
        </Card>
      </div>
      <Modal
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Restore backup?"
        footer={
          <>
            <Button onClick={() => setConfirm(false)}>Cancel</Button>
            <Button
              variant="danger"
              loading={busy === 'restore'}
              onClick={async () => {
                setBusy('restore');
                try {
                  const r = await call('backup:restore', { path: archive! });
                  toast(`Restored. Safety backup: ${r.safetyBackup}`, 'success');
                  setConfirm(false);
                  setTimeout(() => window.location.reload(), 800);
                } catch (e) {
                  toast(errorInfo(e).message, 'error');
                } finally {
                  setBusy(null);
                }
              }}
            >
              Restore
            </Button>
          </>
        }
      >
        <p className="text-muted">Current memory will be replaced by the archive. A full safety backup of the current state is created first so this can be undone.</p>
      </Modal>
    </div>
  );
}
