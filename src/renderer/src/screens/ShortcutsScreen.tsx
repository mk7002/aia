import { copyText } from '../lib/clipboard';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ai } from '../lib/assistant';
import {
  Bell,
  Briefcase,
  CalendarCheck,
  ClipboardCopy,
  ClipboardPaste,
  Coffee,
  ExternalLink,
  FileSearch,
  FileText,
  FlaskConical,
  GitBranch,
  Hammer,
  Heart,
  Languages,
  Mail,
  Music,
  NotebookPen,
  Pencil,
  Rocket,
  Smartphone,
  SpellCheck,
  SquareTerminal,
  Star,
  Sun,
  Timer,
  Volume2,
  Workflow,
  Zap,
} from 'lucide-react';
import {
  ArrowDown,
  ArrowUp,
  Braces,
  Check,
  ChevronDown,
  Copy,
  FolderInput,
  FolderOpen,
  MoreHorizontal,
  Search,
  Pin,
  PinOff,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { pickFolder } from '../components/FolderPicker';
import type { SkillSummary } from '@shared/types';
import {
  describeStep,
  describeTrigger,
  folderTree,
  kindLabel,
  isChangingStep,
  isInFolder,
  normalizeCategory,
  newStepId,
  prettyVariables,
  instantiateTemplate,
  SHORTCUT_COLORS,
  SHORTCUT_ICONS,
  SHORTCUT_TEMPLATES,
  splitArgs,
  STEP_KINDS,
  stepKind,
  type Shortcut,
  type ShortcutDraft,
  type ShortcutInput,
  type ShortcutRun,
  type ShortcutStep,
  type StepField,
} from '@shared/shortcuts';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { timeAgo } from '../lib/format';
import {
  Badge,
  Button,
  cx,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  PageHeader,
  Select,
  Spinner,
  StatusDot,
  Textarea,
  Toggle,
} from '../components/ui';
import { useSkills } from '../components/chat/SkillPicker';
import { triggerVariables, TriggersEditor } from '../components/shortcuts/TriggersEditor';
import {
  Breadcrumb,
  dragShortcut,
  FolderCard,
  FolderHeading,
  FolderTree,
  type DropHandlers,
  type FolderActions,
  type FolderView,
} from '../components/shortcuts/ShortcutFolders';

// ---------------------------------------------------------------- helpers

const ICONS: Record<string, typeof Zap> = {
  Zap,
  Rocket,
  Hammer,
  Smartphone,
  SpellCheck,
  Languages,
  CalendarCheck,
  Sun,
  Coffee,
  Mail,
  FileText,
  Music,
  Briefcase,
  Heart,
  Star,
  Workflow,
  Sparkles,
  Bell,
  ClipboardCopy,
  ClipboardPaste,
  ExternalLink,
  Volume2,
  Timer,
  NotebookPen,
  FileSearch,
  FolderOpen,
  GitBranch,
  SquareTerminal,
  FlaskConical,
};

export function ShortcutIcon({ name, className }: { name: string; className?: string }) {
  const I = ICONS[name] ?? Zap;
  return <I className={className} />;
}

const tilde = (p?: string) => (p ?? '').replace(/^\/Users\/[^/]+/, '~');
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'v$1')
    .slice(0, 30) || 'value';

export function useShortcuts() {
  const [list, setList] = useState<Shortcut[] | null>(null);
  const runs = useApp((s) => s.shortcutRuns);
  const reload = useCallback(async () => setList(await call('shortcuts:list').catch(() => [])), []);
  useEffect(() => {
    void reload();
  }, [reload]);
  // Refresh "last run" info when a run finishes.
  const finished = Object.values(runs).filter((r) => r.status !== 'running').length;
  useEffect(() => {
    if (finished) void reload();
  }, [finished, reload]);
  return { list, reload };
}

// ---------------------------------------------------------------- running (review → inputs → run)

/** Run flow shared by the Shortcuts screen, the dashboard and the command palette. */
export function useShortcutRunner(onChanged?: () => void) {
  const { toast } = useApp();
  const [review, setReview] = useState<Shortcut | null>(null);
  const [asking, setAsking] = useState<Shortcut | null>(null);

  const start = async (s: Shortcut, inputs: Record<string, string> = {}) => {
    try {
      const run = await call('shortcuts:run', { id: s.id, inputs });
      useApp.setState((st) => ({ shortcutRuns: { ...st.shortcutRuns, [s.id]: run } }));
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
  };
  const proceed = (s: Shortcut) => (s.inputs.length ? setAsking(s) : void start(s));
  const run = (s: Shortcut) => (s.trusted ? proceed(s) : setReview(s));

  const modals = (
    <>
      <ReviewModal
        shortcut={review}
        onClose={() => setReview(null)}
        onAllow={async () => {
          const s = review!;
          setReview(null);
          try {
            const t = await call('shortcuts:trust', { id: s.id });
            onChanged?.();
            proceed(t);
          } catch (e) {
            toast(errorInfo(e).message, 'error');
          }
        }}
      />
      <InputsModal
        shortcut={asking}
        onClose={() => setAsking(null)}
        onRun={(values) => (setAsking(null), void start(asking!, values))}
      />
    </>
  );
  return { run, modals };
}

function ReviewModal({
  shortcut: s,
  onClose,
  onAllow,
}: {
  shortcut: Shortcut | null;
  onClose: () => void;
  onAllow: () => void;
}) {
  return (
    <Modal
      open={!!s}
      onClose={onClose}
      title={`Review “${s?.name ?? ''}”`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<ShieldCheck className="size-4" />} onClick={onAllow}>
            Allow &amp; run
          </Button>
        </>
      }
    >
      {s && (
        <div className="space-y-4 text-[0.9em]">
          <p className="text-muted">
            This shortcut will do the following, in order. Once you allow it, it runs with one click — any
            change to its steps asks you again. {ai()}’s safety limits (no admin access, only folders you
            allowed) still apply.
          </p>
          {s.folder && (
            <p className="text-muted">
              Works in <span className="font-mono text-fg">{tilde(s.folder)}</span>
            </p>
          )}
          <ol className="space-y-1.5">
            {s.steps.map((st, i) => (
              <li
                key={st.id}
                className="flex items-start gap-2.5 rounded-xl border border-line bg-surface-2/60 px-3 py-2"
              >
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-surface-3 text-[0.72em] tabular-nums text-muted">
                  {i + 1}
                </span>
                <ShortcutIcon name={stepKind(st.type).icon} className="mt-0.5 size-4 shrink-0 text-accent" />
                <span className="min-w-0 flex-1 break-words font-mono text-[0.86em] text-fg">
                  {prettyVariables(describeStep(st, s.folder, ai()), s.steps, s.inputs)}
                </span>
                {isChangingStep(st) && <Badge tone="warning">changes your Mac</Badge>}
              </li>
            ))}
          </ol>
          {s.inputs.length > 0 && (
            <p className="text-faint">You’ll be asked for: {s.inputs.map((i) => i.label).join(', ')}.</p>
          )}
          {s.triggers?.some((t) => t.enabled) && (
            <div
              className="rounded-xl border border-warning/30 bg-warning/[0.06] p-3"
              data-testid="review-triggers"
            >
              <p className="font-medium text-fg">It will also run by itself:</p>
              <ul className="mt-1 list-disc pl-5 text-muted">
                {s.triggers
                  .filter((t) => t.enabled)
                  .map((t) => (
                    <li key={t.id}>{describeTrigger(t, s.folder)}</li>
                  ))}
              </ul>
              <p className="mt-1 text-[0.86em] text-faint">Automatic runs use the inputs’ default values.</p>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function InputsModal({
  shortcut: s,
  onClose,
  onRun,
}: {
  shortcut: Shortcut | null;
  onClose: () => void;
  onRun: (v: Record<string, string>) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [branches, setBranches] = useState<Record<string, string[] | 'loading' | 'error'>>({});
  useEffect(() => {
    if (!s) return;
    setValues(
      Object.fromEntries(
        s.inputs.map((i) => [i.id, i.default ?? (i.type === 'choice' ? (i.options?.[0] ?? '') : '')]),
      ),
    );
    for (const i of s.inputs.filter((x) => x.type === 'git_branch')) {
      setBranches((b) => ({ ...b, [i.id]: 'loading' }));
      call('shortcuts:branches', { folder: i.folder || s.folder || '' })
        .then((list) => setBranches((b) => ({ ...b, [i.id]: list })))
        .catch(() => setBranches((b) => ({ ...b, [i.id]: 'error' })));
    }
  }, [s]);
  return (
    <Modal
      open={!!s}
      onClose={onClose}
      title={s?.name ?? ''}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            icon={<Play className="size-4 fill-current" />}
            onClick={() => onRun(values)}
          >
            Run
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          onRun(values);
        }}
      >
        {s?.inputs.map((i) => {
          const b = branches[i.id];
          return (
            <Field key={i.id} label={i.label}>
              {i.type === 'choice' ? (
                <Select
                  value={values[i.id] ?? ''}
                  onChange={(e) => setValues({ ...values, [i.id]: e.target.value })}
                >
                  {i.options?.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </Select>
              ) : i.type === 'git_branch' && Array.isArray(b) && b.length ? (
                <Select
                  value={values[i.id] ?? ''}
                  onChange={(e) => setValues({ ...values, [i.id]: e.target.value })}
                  aria-label={i.label}
                >
                  {!b.includes(values[i.id] ?? '') && <option value={values[i.id]}>{values[i.id]}</option>}
                  {b.map((o) => (
                    <option key={o}>{o}</option>
                  ))}
                </Select>
              ) : (
                <Input
                  autoFocus
                  value={values[i.id] ?? ''}
                  onChange={(e) => setValues({ ...values, [i.id]: e.target.value })}
                  placeholder={b === 'loading' ? 'Loading branches…' : ''}
                  aria-label={i.label}
                />
              )}
            </Field>
          );
        })}
        <button type="submit" className="hidden" />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- tiles

function RunProgress({ run }: { run: ShortcutRun }) {
  const done = run.steps.filter((s) => s.status !== 'pending' && s.status !== 'running').length;
  const current = run.steps.find((s) => s.status === 'running');
  return (
    <div className="mt-3">
      <div className="mb-1 flex justify-between gap-2 text-[0.76em] text-muted">
        <span className="truncate">{current?.label ?? 'Starting…'}</span>
        <span className="tabular-nums">
          {done}/{run.steps.length}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-3">
        <div
          className="shimmer h-full rounded-full bg-gradient-to-r from-accent to-accent-2 transition-[width] duration-500"
          style={{ width: `${Math.max(6, (done / run.steps.length) * 100)}%` }}
        />
      </div>
    </div>
  );
}

export function ShortcutTile({
  s,
  run,
  onRun,
  onOpen,
  selected,
  compact,
}: {
  s: Shortcut;
  run?: ShortcutRun;
  onRun: () => void;
  onOpen?: () => void;
  selected?: boolean;
  compact?: boolean;
}) {
  const running = run?.status === 'running';
  return (
    <div
      className={cx(
        'panel panel-hover group relative flex flex-col rounded-2xl p-4 text-left',
        selected && 'border-accent/50',
        onOpen && 'cursor-pointer',
      )}
      style={{ ['--tile' as string]: s.color }}
      onClick={onOpen}
      data-testid={`shortcut-${s.name}`}
    >
      <div className="flex items-start gap-3">
        <span className="icon-tile size-10 shrink-0">
          <ShortcutIcon name={s.icon} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold text-fg">{s.name}</div>
          {!compact && (
            <div className="line-clamp-2 text-[0.8em] text-muted">
              {s.description || `${s.steps.length} steps`}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (running) void call('shortcuts:cancel', { runId: run!.id });
            else onRun();
          }}
          aria-label={running ? `Stop ${s.name}` : `Run ${s.name}`}
          className={cx(
            'grid size-10 shrink-0 place-items-center rounded-full transition-transform active:scale-95',
            running ? 'border border-danger/40 bg-danger/15 text-danger' : 'btn-primary text-accent-contrast',
          )}
        >
          {running ? (
            <Square className="size-3.5 fill-current" />
          ) : (
            <Play className="ml-0.5 size-4 fill-current" />
          )}
        </button>
      </div>
      {running ? (
        <RunProgress run={run!} />
      ) : (
        !compact && (
          <div className="mt-3 flex items-center gap-2 text-[0.74em] text-faint">
            <span>{s.steps.length} steps</span>
            {!s.trusted && <Badge tone="warning">needs review</Badge>}
            {s.triggers?.some((t) => t.enabled) && (
              <span
                className="inline-flex items-center gap-1 text-accent"
                title={s.triggers
                  .filter((t) => t.enabled)
                  .map((t) => describeTrigger(t, s.folder))
                  .join('\n')}
                data-testid="auto-badge"
              >
                <Timer className="size-3" /> auto
              </span>
            )}
            {s.lastStatus && (
              <span className="ml-auto flex items-center gap-1.5">
                <StatusDot
                  tone={
                    s.lastStatus === 'completed'
                      ? 'success'
                      : s.lastStatus === 'failed'
                        ? 'danger'
                        : 'neutral'
                  }
                />
                {s.lastStatus} {s.lastRunAt ? timeAgo(s.lastRunAt) : ''}
              </span>
            )}
          </div>
        )
      )}
    </div>
  );
}

// ---------------------------------------------------------------- run details

const STATUS_TONE = {
  pending: 'neutral',
  running: 'accent',
  done: 'success',
  failed: 'danger',
  skipped: 'neutral',
  cancelled: 'neutral',
} as const;

function RunDetails({ run }: { run: ShortcutRun }) {
  const { toast } = useApp();
  return (
    <div className="space-y-3" data-testid="shortcut-run">
      <ol className="space-y-1.5">
        {run.steps.map((st, i) => (
          <li
            key={st.stepId}
            className="rounded-xl border border-line bg-surface-2/50 px-3 py-2 text-[0.84em]"
          >
            <div className="flex items-center gap-2">
              <span className="w-4 text-right tabular-nums text-faint">{i + 1}</span>
              <StatusDot tone={STATUS_TONE[st.status]} pulse={st.status === 'running'} />
              <span className="min-w-0 flex-1 truncate text-fg">{st.label}</span>
              <span className={cx('text-[0.9em]', st.status === 'failed' ? 'text-danger' : 'text-faint')}>
                {st.status}
              </span>
            </div>
            {st.error && (
              <p className="mt-1 whitespace-pre-wrap break-words pl-6 text-[0.92em] text-danger">
                {st.error}
              </p>
            )}
            {st.output && st.status === 'done' && (
              <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-words pl-6 font-mono text-[0.86em] text-muted">
                {st.output.slice(0, 2000)}
              </pre>
            )}
          </li>
        ))}
      </ol>
      {run.output && run.status === 'completed' && (
        <div className="rounded-xl border border-success/30 bg-success/[0.06] p-3">
          <div className="mb-1 text-[0.74em] font-semibold uppercase tracking-wider text-success">Result</div>
          <p className="break-words font-mono text-[0.84em] text-fg">{run.output.slice(0, 1000)}</p>
          <div className="mt-2 flex gap-2">
            {run.outputIsPath && (
              <Button
                size="sm"
                icon={<FolderOpen className="size-3.5" />}
                onClick={() =>
                  void call('shortcuts:reveal', { path: run.output! }).catch((e) =>
                    toast(errorInfo(e).message, 'error'),
                  )
                }
              >
                Show in Finder
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              icon={<Copy className="size-3.5" />}
              onClick={async () => {
                try {
                  await copyText(run.output!);
                  toast('Copied', 'success');
                } catch (e) {
                  toast(`Couldn’t copy: ${errorInfo(e).message}`, 'error');
                }
              }}
            >
              Copy
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- editor

const emptyDraft = (): ShortcutDraft => ({
  name: '',
  description: '',
  icon: 'Zap',
  color: SHORTCUT_COLORS[0]!,
  inputs: [],
  steps: [],
  notifyOnFinish: true,
  pinned: false,
});

function defaultParams(type: ShortcutStep['type']): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  for (const f of stepKind(type).fields) {
    if (f.default !== undefined) p[f.key] = f.default;
    else if (f.kind === 'folder') p[f.key] = '{{folder}}';
    else if (f.kind === 'args') p[f.key] = [];
    else if (f.kind === 'skills') p[f.key] = [];
    else p[f.key] = '';
  }
  return p;
}

function VariableMenu({
  vars,
  onPick,
}: {
  vars: Array<{ token: string; label: string }>;
  onPick: (token: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!vars.length) return null;
  return (
    <span className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.74em] text-muted hover:bg-surface-3 hover:text-fg"
        aria-label="Insert a value"
      >
        <Braces className="size-3" />
        Insert
      </button>
      {open && (
        <span
          className="absolute right-0 top-full z-40 mt-1 block w-64 rounded-xl border border-line-strong bg-elevated p-1 shadow-panel"
          onMouseLeave={() => setOpen(false)}
        >
          {vars.map((v) => (
            <button
              key={v.token}
              type="button"
              onClick={() => (onPick(v.token), setOpen(false))}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-[0.8em] hover:bg-surface-3"
            >
              <span className="text-fg">{v.label}</span>
              <code className="truncate text-[0.86em] text-faint">{v.token}</code>
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

function FieldInput({
  f,
  value,
  onChange,
  vars,
  skills,
  folder,
}: {
  f: StepField;
  value: unknown;
  onChange: (v: unknown) => void;
  vars: Array<{ token: string; label: string }>;
  skills: SkillSummary[];
  folder?: string;
}) {
  const { toast } = useApp();
  const insert = (t: string) =>
    onChange(`${String(value ?? '')}${String(value ?? '') && !/\s$/.test(String(value)) ? ' ' : ''}${t}`);
  const label = (
    <span className="flex items-center justify-between">
      <span>
        {f.label}
        {f.required && <span className="text-danger"> *</span>}
      </span>
      {(f.kind === 'text' || f.kind === 'textarea') && <VariableMenu vars={vars} onPick={insert} />}
    </span>
  );
  switch (f.kind) {
    case 'textarea':
      return (
        <Field label={label} hint={f.hint}>
          <Textarea
            rows={3}
            value={String(value ?? '')}
            placeholder={f.placeholder}
            onChange={(e) => onChange(e.target.value)}
            aria-label={f.label}
          />
        </Field>
      );
    case 'number':
      return (
        <Field label={f.label} hint={f.hint}>
          <Input
            type="number"
            value={String(value ?? '')}
            onChange={(e) => onChange(Number(e.target.value))}
            aria-label={f.label}
          />
        </Field>
      );
    case 'select':
      return (
        <Field label={f.label}>
          <Select value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} aria-label={f.label}>
            {f.options?.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
      );
    case 'args':
      return (
        <Field label={f.label} hint={f.hint}>
          <Input
            className="font-mono"
            value={((value as string[]) ?? []).map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}
            placeholder={f.placeholder}
            onChange={(e) => onChange(splitArgs(e.target.value))}
            aria-label={f.label}
          />
        </Field>
      );
    case 'folder': {
      const v = String(value ?? '');
      return (
        <Field label={f.label}>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[0.84em] text-muted">
              {v === '{{folder}}'
                ? `Shortcut folder${folder ? ` (${tilde(folder)})` : ''}`
                : tilde(v) || 'Not chosen'}
            </span>
            <Button
              size="sm"
              onClick={async () => {
                try {
                  const p = await pickFolder({
                    title: 'Choose the folder for this shortcut',
                    shortcut: true,
                    defaultPath: v && v !== '{{folder}}' ? v : folder || undefined,
                  });
                  if (p) onChange(p);
                } catch (e) {
                  toast(errorInfo(e).message, 'error');
                }
              }}
            >
              Choose…
            </Button>
            {v !== '{{folder}}' && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onChange('{{folder}}')}
                title="Use the shortcut's folder"
              >
                Use shortcut folder
              </Button>
            )}
          </div>
        </Field>
      );
    }
    case 'skills': {
      const sel = (value as string[]) ?? [];
      return (
        <Field label={f.label}>
          <div className="flex flex-wrap gap-1.5">
            {skills
              .filter((s) => s.enabled)
              .map((s) => {
                const on = sel.includes(s.id);
                return (
                  <button
                    key={s.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onChange(on ? sel.filter((x) => x !== s.id) : [...sel, s.id].slice(0, 5))}
                    className={cx(
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[0.78em] transition-colors',
                      on ? 'border-accent/50 bg-accent/15 text-fg' : 'border-line text-muted hover:text-fg',
                    )}
                  >
                    {on ? <Check className="size-3 text-accent" /> : <Wand2 className="size-3" />}
                    {s.name}
                  </button>
                );
              })}
          </div>
        </Field>
      );
    }
    default:
      return (
        <Field label={label} hint={f.hint}>
          <Input
            value={String(value ?? '')}
            placeholder={f.placeholder}
            onChange={(e) => onChange(e.target.value)}
            aria-label={f.label}
            className={f.key === 'program' || f.key === 'pattern' ? 'font-mono' : undefined}
          />
        </Field>
      );
  }
}

function StepLibrary({ onPick }: { onPick: (t: ShortcutStep['type']) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <Button icon={<Plus className="size-4" />} onClick={() => setOpen(!open)}>
        Add step
      </Button>
      {open && (
        <div
          className="absolute left-0 top-full z-40 mt-2 w-[520px] rounded-2xl border border-line-strong bg-elevated p-2 shadow-panel"
          role="menu"
          aria-label="Step types"
        >
          {(['Everyday', 'Files', 'Developer'] as const).map((g) => (
            <div key={g} className="mb-1">
              <div className="px-2 pb-1 pt-1.5 text-[0.68em] font-semibold uppercase tracking-[0.12em] text-faint">
                {g}
              </div>
              <div className="grid grid-cols-2 gap-1">
                {STEP_KINDS.filter((k) => k.group === g).map((k) => (
                  <button
                    key={k.type}
                    type="button"
                    role="menuitem"
                    onClick={() => (onPick(k.type), setOpen(false))}
                    className="flex items-start gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-surface-3"
                  >
                    <ShortcutIcon name={k.icon} className="mt-0.5 size-4 shrink-0 text-accent" />
                    <span className="min-w-0">
                      <span className="block text-[0.86em] font-medium text-fg">
                        {kindLabel(k.label, ai())}
                      </span>
                      <span className="line-clamp-2 block text-[0.74em] text-faint">{k.description}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function InputRow({
  input,
  onChange,
  onRemove,
}: {
  input: ShortcutInput;
  onChange: (i: ShortcutInput) => void;
  onRemove: () => void;
}) {
  return (
    <div className="grid grid-cols-[1.3fr_0.9fr_1.4fr_auto] items-end gap-2 rounded-xl border border-line bg-surface-2/50 p-2.5">
      <Field label="Ask for">
        <Input
          value={input.label}
          onChange={(e) => onChange({ ...input, label: e.target.value })}
          placeholder="Branch"
          aria-label="Input label"
        />
      </Field>
      <Field label="Type">
        <Select
          value={input.type}
          onChange={(e) => onChange({ ...input, type: e.target.value as ShortcutInput['type'] })}
          aria-label="Input type"
        >
          <option value="text">Text</option>
          <option value="choice">Choice</option>
          <option value="git_branch">Git branch</option>
        </Select>
      </Field>
      {input.type === 'choice' ? (
        <Field label="Choices (comma separated)">
          <Input
            value={(input.options ?? []).join(', ')}
            onChange={(e) =>
              onChange({
                ...input,
                options: e.target.value
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean),
              })
            }
            aria-label="Choices"
          />
        </Field>
      ) : (
        <Field label="Default">
          <Input
            value={input.default ?? ''}
            onChange={(e) => onChange({ ...input, default: e.target.value })}
            placeholder={input.type === 'git_branch' ? 'main' : ''}
            aria-label="Default value"
          />
        </Field>
      )}
      <div className="flex items-center gap-1 pb-1">
        <code className="text-[0.72em] text-faint">{`{{input.${input.id}}}`}</code>
        <IconButton label="Remove input" onClick={onRemove}>
          <X className="size-4" />
        </IconButton>
      </div>
    </div>
  );
}

function Editor({
  initial,
  id,
  folders,
  onClose,
  onSaved,
}: {
  initial: ShortcutDraft;
  id?: string;
  folders: string[];
  onClose: () => void;
  onSaved: (s: Shortcut) => void;
}) {
  const { toast } = useApp();
  const skills = useSkills();
  const [d, setD] = useState<ShortcutDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [iconOpen, setIconOpen] = useState(false);
  const usesFolder =
    JSON.stringify(d.steps).includes('{{folder}}') || d.inputs.some((i) => i.type === 'git_branch');

  const setStep = (i: number, s: ShortcutStep) =>
    setD({ ...d, steps: d.steps.map((x, k) => (k === i ? s : x)) });
  const move = (i: number, dir: -1 | 1) => {
    const steps = [...d.steps];
    const [s] = steps.splice(i, 1);
    steps.splice(i + dir, 0, s!);
    setD({ ...d, steps });
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await call('shortcuts:save', { id, shortcut: d });
      toast(`Saved “${saved.name}”`, 'success');
      onSaved(saved);
    } catch (e) {
      setError(errorInfo(e).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={id ? `Edit “${initial.name}”` : 'New shortcut'}
      footer={
        <>
          {error && (
            <p className="mr-auto self-center text-[0.84em] text-danger" role="alert">
              {error}
            </p>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            Save shortcut
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <div className="flex items-start gap-3">
          <div className="relative">
            <button
              type="button"
              onClick={() => setIconOpen(!iconOpen)}
              className="icon-tile size-12"
              style={{ ['--tile' as string]: d.color }}
              aria-label="Choose icon and color"
            >
              <ShortcutIcon name={d.icon} className="size-6" />
            </button>
            {iconOpen && (
              <div className="absolute left-0 top-full z-40 mt-2 w-72 rounded-2xl border border-line-strong bg-elevated p-3 shadow-panel">
                <div className="grid grid-cols-8 gap-1">
                  {SHORTCUT_ICONS.map((ic) => (
                    <button
                      key={ic}
                      type="button"
                      onClick={() => setD({ ...d, icon: ic })}
                      className={cx(
                        'grid size-7 place-items-center rounded-lg hover:bg-surface-3',
                        d.icon === ic && 'bg-surface-3 text-accent',
                      )}
                      aria-label={ic}
                    >
                      <ShortcutIcon name={ic} className="size-4" />
                    </button>
                  ))}
                </div>
                <div className="mt-3 flex gap-1.5">
                  {SHORTCUT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => (setD({ ...d, color: c }), setIconOpen(false))}
                      className={cx(
                        'size-6 rounded-full ring-offset-2 ring-offset-elevated',
                        d.color === c && 'ring-2 ring-fg',
                      )}
                      style={{ background: c }}
                      aria-label={`Color ${c}`}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="grid flex-1 gap-2">
            <Input
              value={d.name}
              onChange={(e) => setD({ ...d, name: e.target.value })}
              placeholder="Name, e.g. Build app from branch"
              aria-label="Shortcut name"
              className="text-[1.05em] font-medium"
            />
            <Input
              value={d.description}
              onChange={(e) => setD({ ...d, description: e.target.value })}
              placeholder="What it does (optional)"
              aria-label="Shortcut description"
            />
            <div className="flex items-center gap-2">
              <FolderInput className="size-4 shrink-0 text-faint" />
              <Input
                value={d.category ?? ''}
                onChange={(e) => setD({ ...d, category: e.target.value })}
                onBlur={() => setD({ ...d, category: normalizeCategory(d.category) })}
                placeholder="Folder (optional) — e.g. Work/Android; use / for subfolders"
                aria-label="Shortcut folder"
                list="shortcut-folder-options"
                className="text-[0.9em]"
              />
              <datalist id="shortcut-folder-options">
                {folders.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </div>
          </div>
        </div>

        <section>
          <h3 className="mb-2 text-[0.72em] font-semibold uppercase tracking-[0.12em] text-faint">
            Works in folder{usesFolder ? '' : ' (optional)'}
          </h3>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-2 px-3 py-2 font-mono text-[0.86em] text-fg">
              {d.folder ? (
                tilde(d.folder)
              ) : (
                <span className="text-faint">Not chosen — steps use it as {'{{folder}}'}</span>
              )}
            </span>
            <Button
              icon={<FolderOpen className="size-4" />}
              onClick={async () => {
                const p = await pickFolder({
                  title: 'Choose the folder for this shortcut',
                  shortcut: true,
                  defaultPath: d.folder || undefined,
                }).catch(() => null);
                if (p) setD({ ...d, folder: p });
              }}
            >
              Choose folder…
            </Button>
          </div>
          <p className="mt-1 text-[0.76em] text-faint">
            Steps that work with files (Run command, Git, Find newest file) use this folder unless you choose
            another one in the step. Choosing a folder allows {ai()} to work in it (you can remove it later in
            Settings → Workspace).
          </p>
        </section>

        <TriggersEditor
          triggers={d.triggers ?? []}
          folder={d.folder}
          onChange={(triggers) => setD({ ...d, triggers })}
        />

        <section>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-[0.72em] font-semibold uppercase tracking-[0.12em] text-faint">
              Ask when it runs
            </h3>
            <Button
              size="sm"
              variant="ghost"
              icon={<Plus className="size-3.5" />}
              onClick={() =>
                setD({
                  ...d,
                  inputs: [
                    ...d.inputs,
                    { id: `value${d.inputs.length + 1}`, label: '', type: 'text', default: '' },
                  ],
                })
              }
            >
              Add question
            </Button>
          </div>
          {d.inputs.length === 0 ? (
            <p className="text-[0.82em] text-faint">
              Nothing — it runs straight away. Add a question (like “Which branch?”) to fill in each time.
            </p>
          ) : (
            <div className="space-y-2">
              {d.inputs.map((inp, i) => (
                <InputRow
                  key={i}
                  input={inp}
                  onChange={(n) =>
                    setD({
                      ...d,
                      inputs: d.inputs.map((x, k) =>
                        k === i ? { ...n, id: n.label ? slug(n.label) : n.id } : x,
                      ),
                    })
                  }
                  onRemove={() => setD({ ...d, inputs: d.inputs.filter((_, k) => k !== i) })}
                />
              ))}
            </div>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-[0.72em] font-semibold uppercase tracking-[0.12em] text-faint">Steps</h3>
          <ol className="space-y-3">
            {d.steps.map((st, i) => {
              const kind = stepKind(st.type);
              const vars = [
                ...d.inputs.map((x) => ({ token: `{{input.${x.id}}}`, label: x.label || x.id })),
                ...d.steps
                  .slice(0, i)
                  .filter((p) => stepKind(p.type).output)
                  .map((p) => ({
                    token: `{{steps.${p.id}.output}}`,
                    label: `${p.title || kindLabel(stepKind(p.type).label, ai())} → ${stepKind(p.type).output}`,
                  })),
                ...(i > 0 ? [{ token: '{{previous}}', label: 'Previous step’s result' }] : []),
                ...triggerVariables(d.triggers),
                { token: '{{date}}', label: 'Today’s date' },
                { token: '{{time}}', label: 'Current time' },
              ];
              return (
                <li
                  key={st.id}
                  className="rounded-2xl border border-line bg-surface-2/40"
                  data-testid="step-card"
                >
                  <div className="flex items-center gap-2 border-b border-line px-3 py-2">
                    <span className="grid size-6 place-items-center rounded-full bg-surface-3 text-[0.74em] tabular-nums text-muted">
                      {i + 1}
                    </span>
                    <ShortcutIcon name={kind.icon} className="size-4 text-accent" />
                    <span className="text-[0.88em] font-medium text-fg">{kindLabel(kind.label, ai())}</span>
                    <input
                      value={st.title ?? ''}
                      onChange={(e) => setStep(i, { ...st, title: e.target.value || undefined })}
                      placeholder="Label (optional)"
                      aria-label={`Step ${i + 1} label`}
                      className="ml-2 min-w-0 flex-1 bg-transparent text-[0.84em] text-muted placeholder:text-faint focus:outline-none"
                    />
                    {kind.output && (
                      <code className="hidden text-[0.7em] text-faint xl:inline">{`{{steps.${st.id}.output}}`}</code>
                    )}
                    <IconButton label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>
                      <ArrowUp className="size-4" />
                    </IconButton>
                    <IconButton
                      label="Move down"
                      disabled={i === d.steps.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown className="size-4" />
                    </IconButton>
                    <IconButton
                      label="Remove step"
                      onClick={() => setD({ ...d, steps: d.steps.filter((_, k) => k !== i) })}
                    >
                      <Trash2 className="size-4" />
                    </IconButton>
                  </div>
                  <div className="grid gap-3 p-3">
                    {kind.fields
                      .filter((f) => !f.when || f.when.values.includes(String(st.params[f.when.key])))
                      .map((f) => (
                        <FieldInput
                          key={f.key}
                          f={f}
                          value={st.params[f.key]}
                          vars={vars}
                          skills={skills}
                          folder={d.folder}
                          onChange={(v) => setStep(i, { ...st, params: { ...st.params, [f.key]: v } })}
                        />
                      ))}
                    {kind.fields.length === 0 && (
                      <p className="text-[0.82em] text-faint">{kind.description}</p>
                    )}
                    <label className="flex items-center gap-2 text-[0.8em] text-muted">
                      <input
                        type="checkbox"
                        checked={!!st.continueOnError}
                        onChange={(e) =>
                          setStep(i, { ...st, continueOnError: e.target.checked || undefined })
                        }
                      />
                      Continue if this step fails
                    </label>
                  </div>
                </li>
              );
            })}
          </ol>
          <div className="mt-3">
            <StepLibrary
              onPick={(t) =>
                setD({
                  ...d,
                  steps: [...d.steps, { id: newStepId(d.steps), type: t, params: defaultParams(t) }],
                })
              }
            />
          </div>
        </section>

        <section className="grid grid-cols-2 gap-x-6 rounded-2xl border border-line bg-surface-2/40 px-4 py-1">
          <Toggle
            label="Notify me when it finishes"
            checked={d.notifyOnFinish}
            onChange={(v) => setD({ ...d, notifyOnFinish: v })}
          />
          <Toggle label="Pin to dashboard" checked={d.pinned} onChange={(v) => setD({ ...d, pinned: v })} />
        </section>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- screen

function NewMenu({
  onBlank,
  onTemplate,
  onAi,
}: {
  onBlank: () => void;
  onTemplate: (d: ShortcutDraft) => void;
  onAi: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setOpen(!open)}>
        New shortcut <ChevronDown className="size-3.5" />
      </Button>
      {open && (
        <div
          className="absolute right-0 top-full z-40 mt-2 w-80 rounded-2xl border border-line-strong bg-elevated p-1.5 shadow-panel"
          role="menu"
          aria-label="New shortcut"
          onMouseLeave={() => setOpen(false)}
        >
          <MenuItem
            icon={<Plus className="size-4" />}
            title="Blank shortcut"
            sub="Add your own steps"
            onClick={() => (setOpen(false), onBlank())}
          />
          <MenuItem
            icon={<Sparkles className="size-4" />}
            title={`Describe it to ${ai()}`}
            sub="Claude drafts the steps; you review them"
            onClick={() => (setOpen(false), onAi())}
          />
          <div className="my-1 h-px bg-line" />
          <div className="px-2.5 pb-1 pt-1 text-[0.68em] font-semibold uppercase tracking-[0.12em] text-faint">
            Templates
          </div>
          {SHORTCUT_TEMPLATES.map((t) => (
            <MenuItem
              key={t.key}
              icon={<ShortcutIcon name={t.draft.icon} className="size-4" />}
              title={t.draft.name}
              sub={`${t.draft.description}${t.forDevelopers ? ' (for developers)' : ''}`}
              onClick={() => (setOpen(false), onTemplate(instantiateTemplate(t)))}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function MenuItem({
  icon,
  title,
  sub,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  sub: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-surface-3"
    >
      <span className="mt-0.5 text-accent">{icon}</span>
      <span className="min-w-0">
        <span className="block text-[0.88em] font-medium text-fg">{title}</span>
        <span className="line-clamp-2 block text-[0.74em] text-faint">{sub}</span>
      </span>
    </button>
  );
}

function AutomationsSwitch() {
  const [paused, setPaused] = useState<boolean | null>(null);
  useEffect(() => {
    void call('shortcuts:automations', undefined)
      .then((r) => setPaused(r.paused))
      .catch(() => setPaused(false));
  }, []);
  if (paused === null) return null;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={!paused}
      aria-label="Automations"
      onClick={async () => setPaused((await call('shortcuts:automations', { paused: !paused })).paused)}
      className={cx(
        'inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[0.8em]',
        paused ? 'border-warning/40 text-warning' : 'border-line text-muted hover:text-fg',
      )}
      title={
        paused ? 'Automatic runs are paused for every shortcut' : 'Shortcuts with triggers run automatically'
      }
    >
      <Timer className="size-3.5" />
      {paused ? 'Automations paused' : 'Automations on'}
    </button>
  );
}

export function ShortcutsScreen({ shortcutId, autoRun }: { shortcutId?: string; autoRun?: boolean }) {
  const { toast, navigate } = useApp();
  const runs = useApp((s) => s.shortcutRuns);
  const { list, reload } = useShortcuts();
  const { run, modals } = useShortcutRunner(() => void reload());
  const [selected, setSelected] = useState<string | null>(shortcutId ?? null);
  const [editing, setEditing] = useState<{ draft: ShortcutDraft; id?: string } | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiText, setAiText] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [history, setHistory] = useState<ShortcutRun[]>([]);
  const sel = useMemo(() => list?.find((s) => s.id === selected) ?? null, [list, selected]);
  const [savedFolders, setSavedFolders] = useState<string[]>([]);
  const [view, setViewState] = useState<FolderView>(() => {
    try {
      const v = localStorage.getItem('friday.shortcuts.folder');
      return v === null ? null : (JSON.parse(v) as FolderView);
    } catch {
      return null;
    }
  });
  const [query, setQuery] = useState('');
  const setView = (v: FolderView) => {
    setViewState(v);
    setQuery('');
    try {
      localStorage.setItem('friday.shortcuts.folder', JSON.stringify(v));
    } catch {
      /* per-viewer convenience only */
    }
  };
  const loadFolders = useCallback(
    async () => setSavedFolders(await call('shortcuts:folders').catch(() => [])),
    [],
  );
  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);
  const refresh = async () => {
    await Promise.all([reload(), loadFolders()]);
  };

  const all = useMemo(() => list ?? [], [list]);
  const tree = useMemo(() => folderTree(savedFolders, all), [savedFolders, all]);
  const folderList = useMemo(() => {
    const out: string[] = [];
    const walk = (ns: typeof tree) => ns.forEach((n) => (out.push(n.path), walk(n.children)));
    walk(tree);
    return out;
  }, [tree]);
  // A folder that no longer exists (renamed elsewhere) falls back to "All".
  const activeView: FolderView = view && !folderList.includes(view) ? null : view;
  const findNode = (p: string) => {
    let ns = tree;
    let found: (typeof tree)[number] | undefined;
    for (const part of p.split('/')) {
      found = ns.find((n) => n.name === part);
      if (!found) return undefined;
      ns = found.children;
    }
    return found;
  };
  const newDraft = (draft: ShortcutDraft): ShortcutDraft =>
    draft.category || !activeView ? draft : { ...draft, category: activeView };

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast(errorInfo(e).message, 'error');
    }
    await refresh();
  };
  const drop: DropHandlers = {
    moveShortcut: (sid, folder) =>
      void act(async () => {
        const moved = await call('shortcuts:move', { id: sid, folder });
        toast(
          moved.category
            ? `Moved “${moved.name}” to ${moved.category.split('/').join(' › ')}`
            : `“${moved.name}” is no longer in a folder`,
          'success',
        );
      }),
    moveFolder: (from, into) =>
      void act(async () => {
        const to = into
          ? `${into}/${from.slice(from.lastIndexOf('/') + 1)}`
          : from.slice(from.lastIndexOf('/') + 1);
        await call('shortcuts:renameFolder', { from, to });
        if (activeView && isInFolder(activeView, from)) setView(to + activeView.slice(from.length));
      }),
  };
  const folderActions: FolderActions = {
    ...drop,
    create: (parent, name) =>
      void act(async () => {
        const folder = parent ? `${parent}/${name}` : name;
        await call('shortcuts:createFolder', { folder });
        setView(normalizeCategory(folder));
      }),
    rename: (folder, name) =>
      void act(async () => {
        const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
        const to = parent ? `${parent}/${name}` : name;
        await call('shortcuts:renameFolder', { from: folder, to });
        if (activeView && isInFolder(activeView, folder))
          setView(normalizeCategory(to) + activeView.slice(folder.length));
      }),
    remove: (folder) => {
      const n = findNode(folder);
      const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
      const where = parent ? `“${parent.split('/').join(' › ')}”` : '“Not in a folder”';
      if (
        n &&
        n.count + n.children.length > 0 &&
        !window.confirm(
          `Remove the folder “${n.name}”? Nothing is deleted — its ${n.count} shortcut${n.count === 1 ? '' : 's'}${n.children.length ? ' and subfolders' : ''} move to ${where}.`,
        )
      )
        return;
      void act(async () => {
        await call('shortcuts:deleteFolder', { folder });
        if (activeView && isInFolder(activeView, folder)) setView(parent || null);
      });
    },
  };

  const q = query.trim().toLowerCase();
  const matches = (s: Shortcut) =>
    !q || [s.name, s.description, s.category ?? ''].some((t) => t.toLowerCase().includes(q));
  const groups = (items: Shortcut[]) => {
    const by = new Map<string, Shortcut[]>();
    for (const s of items) by.set(s.category ?? '', [...(by.get(s.category ?? '') ?? []), s]);
    return [...by.entries()].sort(([a], [b]) =>
      a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, undefined, { sensitivity: 'base' }),
    );
  };

  const selectedRunStatus = selected ? runs[selected]?.status : undefined;
  useEffect(() => {
    if (!selected) return;
    void call('shortcuts:runs', { shortcutId: selected })
      .then(setHistory)
      .catch(() => setHistory([]));
  }, [selected, selectedRunStatus]);

  // Opened from the command palette or dashboard with "run".
  useEffect(() => {
    if (autoRun && shortcutId && list) {
      const s = list.find((x) => x.id === shortcutId);
      if (s) run(s);
      navigate({ name: 'shortcuts', shortcutId });
    }
  }, [autoRun, shortcutId, list]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = sel ? (runs[sel.id] ?? history[0]) : undefined;
  const {
    id: _i,
    trusted: _t,
    createdAt: _c,
    updatedAt: _u,
    lastRunAt: _l,
    lastStatus: _s,
    ...selDraft
  } = (sel ?? {}) as Shortcut;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Shortcuts"
        subtitle={`One-click buttons that run a chain of steps — ask ${ai()}, copy, notify, open apps, or build your project.`}
        actions={
          <div className="flex items-center gap-3">
            {all.some((x) => x.triggers?.some((t) => t.enabled)) && <AutomationsSwitch />}
            <NewMenu
              onBlank={() => setEditing({ draft: newDraft(emptyDraft()) })}
              onTemplate={(draft) => setEditing({ draft: newDraft(draft) })}
              onAi={() => setAiOpen(true)}
            />
          </div>
        }
      />
      <div className="flex min-h-0 flex-1 gap-4 px-8 pb-8">
        {list && list.length > 0 && (
          <aside className="panel w-[230px] shrink-0 overflow-hidden rounded-2xl p-2">
            <FolderTree
              tree={tree}
              view={activeView}
              total={all.length}
              ungrouped={all.filter((s) => !s.category).length}
              onView={setView}
              actions={folderActions}
            />
          </aside>
        )}
        <div className="min-w-0 flex-1 overflow-y-auto">
          {!list ? (
            <Spinner />
          ) : list.length === 0 ? (
            <EmptyState
              icon={<Workflow className="size-5" />}
              title="No shortcuts yet"
              action={
                <NewMenu
                  onBlank={() => setEditing({ draft: newDraft(emptyDraft()) })}
                  onTemplate={(draft) => setEditing({ draft: newDraft(draft) })}
                  onAi={() => setAiOpen(true)}
                />
              }
            >
              Start from a template — “Fix grammar in clipboard”, “Plan my day”, “Build app from branch” — or
              describe what you want and {ai()} drafts it.
            </EmptyState>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center gap-3">
                <Breadcrumb view={activeView} onView={setView} drop={drop} />
                <label className="ml-auto flex w-64 items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[0.86em] focus-within:border-accent/50">
                  <Search className="size-3.5 text-faint" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search all shortcuts"
                    aria-label="Search shortcuts"
                    className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-faint"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setQuery('')}
                      className="text-faint hover:text-fg"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </label>
              </div>
              {(() => {
                const tiles = (items: Shortcut[]) => (
                  <div className="stagger grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
                    {items.map((s) => (
                      <div key={s.id} draggable onDragStart={dragShortcut(s.id)} className="min-w-0">
                        <ShortcutTile
                          s={s}
                          run={runs[s.id]}
                          selected={s.id === selected}
                          onOpen={() => setSelected(s.id)}
                          onRun={() => (setSelected(s.id), run(s))}
                        />
                      </div>
                    ))}
                  </div>
                );
                const grouped = (items: Shortcut[]) =>
                  items.length === 0 ? (
                    <p className="py-10 text-center text-[0.9em] text-faint">
                      {q ? `No shortcuts match “${query.trim()}”.` : 'No shortcuts here.'}
                    </p>
                  ) : (
                    <div className="space-y-6">
                      {groups(items).map(([folder, items2]) => (
                        <section key={folder || '-'} aria-label={folder || 'Not in a folder'}>
                          <FolderHeading
                            folder={folder}
                            count={items2.length}
                            onOpen={() => setView(folder)}
                          />
                          {tiles(items2)}
                        </section>
                      ))}
                    </div>
                  );
                if (q)
                  return grouped(
                    all.filter(
                      (s) =>
                        isInFolder(s.category, activeView ?? '') &&
                        (activeView !== '' || !s.category) &&
                        matches(s),
                    ),
                  );
                if (activeView === null) return grouped(all);
                if (activeView === '') return grouped(all.filter((s) => !s.category));
                const node = findNode(activeView);
                const here = all.filter((s) => (s.category ?? '') === activeView);
                return (
                  <div className="space-y-6">
                    {node && node.children.length > 0 && (
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
                        {node.children.map((c) => (
                          <FolderCard key={c.path} node={c} onOpen={() => setView(c.path)} drop={drop} />
                        ))}
                      </div>
                    )}
                    {here.length > 0
                      ? tiles(here)
                      : !node?.children.length && (
                          <EmptyState icon={<FolderOpen className="size-5" />} title="This folder is empty">
                            Drag shortcuts here from another folder, or create a new one — it’s saved in this
                            folder.
                          </EmptyState>
                        )}
                  </div>
                );
              })()}
            </>
          )}
        </div>

        {sel && (
          <aside
            className="panel anim-rise flex w-[380px] shrink-0 flex-col overflow-hidden rounded-2xl"
            aria-label="Shortcut details"
          >
            <div
              className="flex items-start gap-3 border-b border-line p-4"
              style={{ ['--tile' as string]: sel.color }}
            >
              <span className="icon-tile size-10 shrink-0">
                <ShortcutIcon name={sel.icon} className="size-5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-fg">{sel.name}</div>
                <div className="text-[0.78em] text-muted">
                  {sel.description || `${sel.steps.length} steps`}
                </div>
                {sel.triggers?.some((t) => t.enabled) && (
                  <ul
                    className="mt-1.5 space-y-0.5 text-[0.76em] text-accent"
                    aria-label="Runs automatically"
                  >
                    {sel.triggers
                      .filter((t) => t.enabled)
                      .map((t) => (
                        <li key={t.id} className="flex items-center gap-1.5">
                          <Timer className="size-3.5 shrink-0" />
                          <span className="truncate">{describeTrigger(t, sel.folder)}</span>
                        </li>
                      ))}
                  </ul>
                )}
                <label className="mt-1.5 flex items-center gap-1.5 text-[0.76em] text-faint">
                  <FolderInput className="size-3.5" />
                  <select
                    aria-label="Move to folder"
                    value={sel.category ?? ''}
                    onChange={(e) => drop.moveShortcut(sel.id, e.target.value)}
                    className="min-w-0 max-w-[230px] truncate rounded-md bg-transparent py-0.5 text-muted hover:text-fg"
                  >
                    <option value="">Not in a folder</option>
                    {folderList.map((f) => (
                      <option key={f} value={f}>
                        {f.split('/').join(' › ')}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <IconButton label="Close details" onClick={() => setSelected(null)}>
                <X className="size-4" />
              </IconButton>
            </div>
            <div className="flex flex-wrap gap-2 border-b border-line p-3">
              <Button
                size="sm"
                variant="primary"
                icon={<Play className="size-3.5 fill-current" />}
                disabled={runs[sel.id]?.status === 'running'}
                onClick={() => run(sel)}
              >
                Run
              </Button>
              <Button
                size="sm"
                icon={<Pencil className="size-3.5" />}
                onClick={() => setEditing({ draft: selDraft as ShortcutDraft, id: sel.id })}
              >
                Edit
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<Copy className="size-3.5" />}
                onClick={() =>
                  setEditing({ draft: { ...(selDraft as ShortcutDraft), name: `${sel.name} copy` } })
                }
              >
                Duplicate
              </Button>
              <IconButton
                label={sel.pinned ? 'Unpin from dashboard' : 'Pin to dashboard'}
                onClick={async () => (
                  await call('shortcuts:pin', { id: sel.id, pinned: !sel.pinned }),
                  void reload()
                )}
              >
                {sel.pinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
              </IconButton>
              <IconButton
                label="Delete shortcut"
                onClick={async () => {
                  if (!window.confirm(`Delete “${sel.name}”?`)) return;
                  try {
                    await call('shortcuts:delete', { id: sel.id });
                    setSelected(null);
                    await reload();
                  } catch (e) {
                    toast(errorInfo(e).message, 'error');
                  }
                }}
              >
                <Trash2 className="size-4" />
              </IconButton>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {current ? (
                <>
                  <div className="mb-2 flex items-center gap-2 text-[0.78em] text-faint">
                    <MoreHorizontal className="size-3.5" />
                    {current.status === 'running'
                      ? 'Running now'
                      : `Last run ${timeAgo(current.finishedAt ?? current.startedAt)} · ${current.status}`}
                  </div>
                  <RunDetails run={current} />
                </>
              ) : (
                <div>
                  <p className="mb-2 text-[0.8em] text-faint">Steps</p>
                  <ol className="space-y-1.5">
                    {sel.steps.map((st, i) => (
                      <li key={st.id} className="flex gap-2 text-[0.82em] text-muted">
                        <span className="tabular-nums text-faint">{i + 1}.</span>
                        {st.title ||
                          prettyVariables(describeStep(st, sel.folder, ai()), sel.steps, sel.inputs)}
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {history.length > 1 && (
                <div className="mt-5">
                  <p className="mb-1.5 text-[0.72em] font-semibold uppercase tracking-[0.12em] text-faint">
                    History
                  </p>
                  <ul className="space-y-1 text-[0.8em]">
                    {history.slice(0, 8).map((h) => (
                      <li key={h.id} className="flex items-center gap-2 text-muted">
                        <StatusDot
                          tone={
                            h.status === 'completed'
                              ? 'success'
                              : h.status === 'failed'
                                ? 'danger'
                                : h.status === 'running'
                                  ? 'accent'
                                  : 'neutral'
                          }
                        />
                        <span className="flex-1 truncate">
                          {h.status}
                          {h.trigger && <span className="text-faint"> · auto: {h.trigger}</span>}
                        </span>
                        <span className="text-faint">{timeAgo(h.startedAt)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {editing && (
        <Editor
          initial={editing.draft}
          id={editing.id}
          folders={folderList}
          onClose={() => setEditing(null)}
          onSaved={(s) => {
            setEditing(null);
            setSelected(s.id);
            void refresh();
          }}
        />
      )}
      <Modal
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title="Describe your shortcut"
        footer={
          <>
            <Button onClick={() => setAiOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={aiBusy}
              icon={<Sparkles className="size-4" />}
              disabled={aiText.trim().length < 3}
              onClick={async () => {
                setAiBusy(true);
                try {
                  const draft = await call('shortcuts:draft', { description: aiText });
                  setAiOpen(false);
                  setAiText('');
                  setEditing({ draft: newDraft(draft) });
                } catch (e) {
                  toast(errorInfo(e).message, 'error');
                } finally {
                  setAiBusy(false);
                }
              }}
            >
              Draft it
            </Button>
          </>
        }
      >
        <Textarea
          rows={4}
          autoFocus
          value={aiText}
          onChange={(e) => setAiText(e.target.value)}
          placeholder="e.g. Every morning, open my calendar and Gmail, then tell me my top 3 priorities out loud."
          aria-label="Describe the shortcut"
        />
        <p className="mt-2 text-[0.8em] text-faint">
          {ai()} drafts the steps; nothing runs until you save and review it.
        </p>
      </Modal>
      {modals}
    </div>
  );
}
