import { useCallback, useEffect, useState } from 'react';
import { ACCENT_PRESETS } from '@shared/accent';
import { Copy, Cpu, FolderOpen, FolderPlus, Pencil, Plus, Power, Trash2, Upload } from 'lucide-react';
import type { ChipInfo } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { dateTime, timeAgo } from '../lib/format';
import { Badge, Button, cx, EmptyState, Field, Input, Modal, PageHeader, Spinner, Textarea, Toggle } from '../components/ui';
import { pickFolder } from '../components/FolderPicker';

const ACCENT_HEX: Record<string, string> = ACCENT_PRESETS;

function ChipAvatar({ chip, size = 'md' }: { chip: Pick<ChipInfo, 'name' | 'accent'> & { accentColor?: string | null }; size?: 'md' | 'lg' }) {
  const color = chip.accentColor ?? ACCENT_HEX[chip.accent ?? 'cyan'] ?? ACCENT_HEX.cyan;
  return (
    <div
      className={cx('grid shrink-0 place-items-center rounded-xl border bg-surface-2 font-bold', size === 'lg' ? 'size-14 text-[1.5em]' : 'size-11 text-[1.15em]')}
      style={{ color, borderColor: `${color}66`, boxShadow: `0 0 22px -8px ${color}` }}
      aria-hidden
    >
      {chip.name.charAt(0).toUpperCase()}
    </div>
  );
}

type Dialog =
  | { kind: 'create' }
  | { kind: 'duplicate'; chip: ChipInfo }
  | { kind: 'rename'; chip: ChipInfo }
  | { kind: 'load'; chip: ChipInfo }
  | { kind: 'import'; archive: string }
  | null;

export function ChipsScreen() {
  const { toast, live } = useApp();
  const [chips, setChips] = useState<ChipInfo[] | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', copyUserProfile: true, accent: 'violet' as 'cyan' | 'blue' | 'violet', location: '' });

  const load = useCallback(async () => {
    try {
      setChips(await call('chips:list'));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  }, [toast]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    try {
      await fn();
      if (success) toast(success, 'success');
      setDialog(null);
      await load();
    } catch (e) {
      const info = errorInfo(e);
      toast(info.message + (info.details ? ` — ${info.details}` : ''), 'error');
    } finally {
      setBusy(false);
    }
  };

  const active = chips?.find((c) => c.active);
  const running = Object.keys(live).length > 0;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Memory chips"
        subtitle="Each chip is a complete, portable mind — personality, rules, memory, skills, conversations and settings in one folder. Load a chip and the assistant becomes it. Your login is shared by all chips."
        actions={
          <>
            <Button
              size="sm"
              icon={<Upload className="size-3.5" />}
              onClick={async () => {
                const archive = await call('backup:selectArchive');
                if (archive) {
                  setForm({ ...form, name: '' });
                  setDialog({ kind: 'import', archive });
                }
              }}
            >
              Import from backup
            </Button>
            <Button
              size="sm"
              icon={<FolderPlus className="size-3.5" />}
              onClick={async () => {
                const dir = await pickFolder({ title: 'Choose a folder that contains a FRIDAY memory chip' });
                if (dir) await run(() => call('chips:addExisting', { path: dir }), 'Chip added to the library');
              }}
            >
              Add chip folder
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Plus className="size-3.5" />}
              onClick={() => {
                setForm({ name: '', description: '', copyUserProfile: true, accent: 'violet', location: '' });
                setDialog({ kind: 'create' });
              }}
            >
              New chip
            </Button>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-8">
        {!chips ? (
          <Spinner />
        ) : chips.length === 0 ? (
          <EmptyState icon={<Cpu className="size-5" />} title="No chips yet" />
        ) : (
          <div className="mx-auto max-w-5xl space-y-6">
            {active && (
              <section className="rounded-2xl border border-accent/40 bg-surface p-6 accent-glow" data-testid="active-chip">
                <div className="flex items-start gap-5">
                  <ChipAvatar chip={active} size="lg" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <h2 className="text-[1.4em] font-semibold tracking-[0.12em] text-fg">{active.name.toUpperCase()}</h2>
                      <Badge tone="accent">loaded</Badge>
                    </div>
                    {active.description && <p className="mt-1 text-muted">{active.description}</p>}
                    <p className="mt-2 truncate font-mono text-[0.8em] text-faint">{active.path}</p>
                    <p className="text-[0.8em] text-faint">Created {dateTime(active.createdAt)}</p>
                  </div>
                  <div className="flex flex-col gap-2">
                    <Button size="sm" icon={<Pencil className="size-3.5" />} onClick={() => (setForm({ ...form, name: active.name, description: active.description }), setDialog({ kind: 'rename', chip: active }))}>
                      Rename
                    </Button>
                    <Button size="sm" icon={<Copy className="size-3.5" />} onClick={() => (setForm({ ...form, name: '' }), setDialog({ kind: 'duplicate', chip: active }))}>
                      Duplicate
                    </Button>
                    <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void call('app:openPath', { path: active.path })}>
                      Show in Finder
                    </Button>
                  </div>
                </div>
              </section>
            )}

            <div className="grid grid-cols-2 gap-4">
              {chips
                .filter((c) => !c.active)
                .map((c) => (
                  <div key={c.path} className={cx('rounded-xl border border-line bg-surface p-4', !c.available && 'opacity-60')} data-testid="chip-card">
                    <div className="flex items-start gap-3">
                      <ChipAvatar chip={c} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold tracking-[0.1em] text-fg">{c.name.toUpperCase()}</span>
                          {!c.available && <Badge tone="warning">folder missing</Badge>}
                        </div>
                        {c.description && <p className="mt-0.5 line-clamp-2 text-[0.86em] text-muted">{c.description}</p>}
                        <p className="mt-1 truncate font-mono text-[0.76em] text-faint" title={c.path}>{c.path}</p>
                        <p className="text-[0.76em] text-faint">{c.lastLoadedAt ? `Last loaded ${timeAgo(c.lastLoadedAt)}` : 'Never loaded'}</p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="primary" icon={<Power className="size-3.5" />} disabled={!c.available || running} title={running ? 'Stop running tasks first' : undefined} onClick={() => setDialog({ kind: 'load', chip: c })}>
                        Load
                      </Button>
                      <Button size="sm" icon={<Copy className="size-3.5" />} disabled={!c.available} onClick={() => (setForm({ ...form, name: '' }), setDialog({ kind: 'duplicate', chip: c }))}>
                        Duplicate
                      </Button>
                      <Button size="sm" variant="ghost" icon={<FolderOpen className="size-3.5" />} disabled={!c.available} onClick={() => void call('app:openPath', { path: c.path })}>
                        Finder
                      </Button>
                      <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => void run(() => call('chips:remove', { path: c.path }), `Removed ${c.name} from the list (its folder was kept)`)}>
                        Remove
                      </Button>
                    </div>
                  </div>
                ))}
            </div>
            {chips.length === 1 && (
              <p className="text-center text-[0.88em] text-faint">Only one chip so far. Create JARVIS, ULTRON or any mind you like — each starts with FRIDAY’s default knowledge and learns separately from you.</p>
            )}
          </div>
        )}
      </div>

      <Modal
        open={dialog?.kind === 'create'}
        onClose={() => setDialog(null)}
        title="New memory chip"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} disabled={!form.name.trim()} onClick={() => void run(() => call('chips:create', { name: form.name, description: form.description || undefined, copyUserProfile: form.copyUserProfile, accent: form.accent, location: form.location || undefined }), `Chip ${form.name.toUpperCase()} created — load it when you are ready`)}>
              Create chip
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Name" hint="Becomes the assistant’s name: “You are JARVIS…”.">
            <Input autoFocus placeholder="JARVIS" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Description (optional)">
            <Textarea rows={2} placeholder="Home automation and research assistant" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <div>
            <p className="mb-1.5 text-[0.86em] font-medium text-muted">Accent</p>
            <div className="flex gap-2">
              {(['cyan', 'blue', 'violet'] as const).map((a) => (
                <button type="button" key={a} aria-pressed={form.accent === a} onClick={() => setForm({ ...form, accent: a })} className={cx('flex items-center gap-2 rounded-lg border px-3 py-1.5 text-[0.86em] capitalize', form.accent === a ? 'border-accent text-fg' : 'border-line text-muted')}>
                  <span className="size-3 rounded-full" style={{ background: ACCENT_HEX[a] }} />
                  {a}
                </button>
              ))}
            </div>
          </div>
          <Toggle label="Copy my profile (USER.md)" description="The new chip already knows who you are. Long-term memory, conversations and projects start empty." checked={form.copyUserProfile} onChange={(v) => setForm({ ...form, copyUserProfile: v })} />
          <Field label="Location" hint={form.location ? undefined : 'Default: ~/FRIDAY-Chips/<name>'}>
            <div className="flex gap-2">
              <Button
                className="flex-1 justify-start"
                icon={<FolderOpen className="size-4" />}
                onClick={async () => {
                  const dir = await pickFolder({ title: 'Where should this chip live?' });
                  if (dir) setForm({ ...form, location: dir });
                }}
              >
                <span className="truncate font-mono text-[0.86em]">{form.location || 'Default location'}</span>
              </Button>
              {form.location && <Button variant="ghost" onClick={() => setForm({ ...form, location: '' })}>Reset</Button>}
            </div>
          </Field>
          <p className="rounded-lg border border-line bg-surface-2 p-3 text-[0.82em] text-muted">
            The chip starts with FRIDAY’s default knowledge — personality, operating rules, the 10 built-in skills — personalised with its name. Everything else it learns from you, separately from your other chips.
          </p>
        </div>
      </Modal>

      <Modal
        open={dialog?.kind === 'duplicate' || dialog?.kind === 'import'}
        onClose={() => setDialog(null)}
        title={dialog?.kind === 'import' ? 'Import chip from backup' : `Duplicate ${dialog?.kind === 'duplicate' ? dialog.chip.name.toUpperCase() : ''}`}
        footer={
          <>
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={dialog?.kind === 'duplicate' && !form.name.trim()}
              onClick={() =>
                dialog?.kind === 'import'
                  ? void run(() => call('chips:import', { archive: dialog.archive, name: form.name.trim() || undefined }), 'Chip imported')
                  : dialog?.kind === 'duplicate' && void run(() => call('chips:duplicate', { path: dialog.chip.path, name: form.name }), `Created ${form.name.toUpperCase()}`)
              }
            >
              {dialog?.kind === 'import' ? 'Import' : 'Duplicate'}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {dialog?.kind === 'import' ? (
            <p className="text-[0.88em] text-muted">
              Creates a new chip from <span className="break-all font-mono text-fg">{dialog.archive}</span>. The archive is validated first; your current chip is not changed.
            </p>
          ) : (
            <p className="text-[0.88em] text-muted">Copies all memory, conversations and settings into a new chip with its own name and identity — a fork that then learns separately.</p>
          )}
          <Field label={dialog?.kind === 'import' ? 'Name (optional — defaults to the archived chip’s name)' : 'New name'}>
            <Input autoFocus placeholder={dialog?.kind === 'import' ? '' : 'ULTRON'} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={dialog?.kind === 'rename'}
        onClose={() => setDialog(null)}
        title="Rename chip"
        footer={
          <>
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!form.name.trim()}
              onClick={() =>
                void run(async () => {
                  await call('chips:rename', { name: form.name, description: form.description });
                  useApp.setState({ info: await call('app:info') });
                }, 'Chip updated')
              }
            >
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Name" hint="SOUL.md and AGENTS.md are updated to the new name (previous versions are backed up).">
            <Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Description">
            <Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={dialog?.kind === 'load'}
        onClose={() => setDialog(null)}
        title={dialog?.kind === 'load' ? `Load ${dialog.chip.name.toUpperCase()}?` : ''}
        footer={
          <>
            <Button onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} icon={<Power className="size-3.5" />} onClick={() => dialog?.kind === 'load' && void run(() => call('chips:load', { path: dialog.chip.path }))}>
              Load chip
            </Button>
          </>
        }
      >
        <p className="text-muted">
          {active?.name.toUpperCase()} is saved and unloaded, and {dialog?.kind === 'load' ? dialog.chip.name.toUpperCase() : ''} takes over with its own personality, memory, conversations, projects and settings. You can switch back at any time.
        </p>
      </Modal>
    </div>
  );
}
