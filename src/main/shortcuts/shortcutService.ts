import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  describeStep,
  expandFolders,
  fillVariables,
  newTrigger,
  prettyVariables,
  isInFolder,
  normalizeCategory,
  reparent,
  STEP_KINDS,
  stepKind,
  VARIABLE_RE,
  type Shortcut,
  type ShortcutDraft,
  type ShortcutRun,
  type ShortcutStep,
  type ShortcutTrigger,
} from '@shared/shortcuts';
import { CancelledError, FridayError, isCancelled, toFridayError } from '../core/errors';
import { redact } from '../core/redact';
import { newId, nowIso } from '../core/util';
import type { FridayApp } from '../services/app';
import type { ToolContext } from '../tools/types';

/** Desktop actions only the Electron shell can perform (injected; faked in tests). */
export interface DesktopHooks {
  openPath(p: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  revealPath(p: string): void;
  readClipboard(): Promise<string> | string;
  writeClipboard(text: string): Promise<void> | void;
}

type Row = Record<string, unknown>;

// ---------------------------------------------------------------- validation

const ident = z.string().regex(/^[a-zA-Z][\w-]{0,40}$/, 'Use letters, numbers, - or _');
const str = (max: number) => z.string().max(max);
const folder = z.string().trim().min(1, 'Choose a folder').max(4096);

const PARAMS: Record<ShortcutStep['type'], z.ZodType<Record<string, unknown>>> = {
  ask_claude: z.object({
    prompt: str(8000).min(1, 'Write the request'),
    skillIds: z
      .array(z.string().regex(/^[a-z0-9-]+$/))
      .max(5)
      .default([]),
  }),
  notify: z.object({ title: str(200).min(1, 'Add a title'), message: str(2000).default('') }),
  copy: z.object({ text: str(100_000).min(1, 'Add the text to copy') }),
  read_clipboard: z.object({}),
  open: z.object({ target: str(4096).min(1, 'Say what to open') }),
  speak: z.object({ text: str(4000).min(1, 'Add the text to say') }),
  wait: z.object({ seconds: z.coerce.number().int().min(1).max(3600) }),
  save_note: z.object({ text: str(1000).min(3, 'Add the note text') }),
  find_file: z.object({ folder, pattern: str(300).min(1, 'Add a file pattern') }),
  reveal: z.object({ path: str(4096).min(1, 'Add the path') }),
  git: z
    .object({
      folder,
      action: z.enum(['stash', 'switch', 'pull', 'fetch', 'status']),
      branch: str(200).optional(),
    })
    .refine((p) => p.action !== 'switch' || !!p.branch?.trim(), {
      message: 'Add the branch to switch to',
      path: ['branch'],
    }),
  command: z.object({
    folder,
    program: str(200).min(1, 'Add the program'),
    args: z.array(str(4000)).max(100).default([]),
    timeoutMinutes: z.coerce.number().int().min(1).max(240).default(30),
  }),
};

const DraftSchema = z.object({
  name: str(80).trim().min(1, 'Give the shortcut a name'),
  description: str(300).default(''),
  folder: str(4096).optional(),
  icon: str(40).default('Zap'),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#22d3ee'),
  notifyOnFinish: z.boolean().default(true),
  pinned: z.boolean().default(false),
  category: str(300).optional(),
  triggers: z
    .array(
      z.discriminatedUnion('type', [
        z.object({
          id: ident,
          type: z.literal('schedule'),
          enabled: z.boolean().default(true),
          time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:30'),
          days: z.array(z.number().int().min(1).max(7)).min(1, 'Pick at least one day').max(7),
        }),
        z.object({
          id: ident,
          type: z.literal('interval'),
          enabled: z.boolean().default(true),
          minutes: z.coerce
            .number()
            .int()
            .min(15, 'Every 15 minutes at most')
            .max(7 * 24 * 60),
        }),
        z.object({
          id: ident,
          type: z.literal('file'),
          enabled: z.boolean().default(true),
          folder: str(4096).min(1, 'Choose the folder to watch'),
          pattern: str(200).default('*'),
        }),
        z.object({
          id: ident,
          type: z.literal('git'),
          enabled: z.boolean().default(true),
          folder: str(4096).min(1, 'Choose the repository'),
          branch: z.string().regex(/^(?!-)(?!.*\.\.)[\w./-]{1,200}$/, 'Enter a valid branch name'),
          remote: z.boolean().default(true),
          everyMinutes: z.coerce
            .number()
            .int()
            .min(5, 'Check every 5 minutes at most')
            .max(24 * 60)
            .default(10),
        }),
        z.object({
          id: ident,
          type: z.literal('app'),
          enabled: z.boolean().default(true),
          app: z
            .string()
            .trim()
            .regex(
              /^[\w .+&'-]{1,60}$/,
              'Enter the app name as it appears in Applications, e.g. Android Studio',
            ),
        }),
      ]),
    )
    .max(5, 'Up to 5 triggers per shortcut')
    .default([]),
  inputs: z
    .array(
      z.object({
        id: ident,
        label: str(120).min(1),
        type: z.enum(['text', 'choice', 'git_branch']),
        default: str(500).optional(),
        options: z.array(str(200)).max(30).optional(),
        folder: str(4096).optional(),
      }),
    )
    .max(10)
    .default([]),
  steps: z
    .array(
      z.object({
        id: ident,
        type: z.enum(STEP_KINDS.map((k) => k.type) as [ShortcutStep['type'], ...ShortcutStep['type'][]]),
        title: str(120).optional(),
        continueOnError: z.boolean().optional(),
        params: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1, 'Add at least one step')
    .max(40),
});

/** Validate a shortcut definition; returns a clean copy or throws with a readable message. */
export function validateDraft(raw: unknown): ShortcutDraft {
  const d = DraftSchema.safeParse(raw);
  if (!d.success) throw new FridayError('validation', d.error.issues[0]?.message ?? 'Invalid shortcut');
  const ids = new Set<string>();
  const steps: ShortcutStep[] = d.data.steps.map((s, i) => {
    if (ids.has(s.id)) throw new FridayError('validation', `Two steps use the id “${s.id}”.`);
    ids.add(s.id);
    // An empty folder means "the shortcut's folder".
    const params = { ...s.params };
    for (const f of stepKind(s.type).fields)
      if (f.kind === 'folder' && !String(params[f.key] ?? '').trim()) params[f.key] = '{{folder}}';
    const p = PARAMS[s.type].safeParse(params);
    if (!p.success)
      throw new FridayError(
        'validation',
        `Step ${i + 1} (${stepKind(s.type).label}): ${p.error.issues[0]?.message ?? 'invalid settings'}`,
      );
    return {
      id: s.id,
      type: s.type,
      ...(s.title ? { title: s.title } : {}),
      ...(s.continueOnError ? { continueOnError: true } : {}),
      params: p.data,
    };
  });
  const inputIds = new Set<string>();
  for (const inp of d.data.inputs) {
    if (inputIds.has(inp.id)) throw new FridayError('validation', `Two inputs use the name “${inp.id}”.`);
    inputIds.add(inp.id);
    if (inp.type === 'choice' && !inp.options?.length)
      throw new FridayError('validation', `Add choices for “${inp.label}”.`);
  }
  if (
    !d.data.folder?.trim() &&
    (JSON.stringify(steps).includes('{{folder}}') ||
      d.data.inputs.some((i) => i.type === 'git_branch' && !i.folder))
  )
    throw new FridayError(
      'validation',
      'Choose the folder this shortcut works in (“Works in folder” at the top).',
    );
  // Variables must point at inputs and earlier steps.
  steps.forEach((s, i) => {
    for (const m of JSON.stringify(s.params).matchAll(VARIABLE_RE)) {
      const name = m[1]!;
      if (name.startsWith('input.') && !inputIds.has(name.slice(6)))
        throw new FridayError(
          'validation',
          `Step ${i + 1} uses {{${name}}}, but there is no input called “${name.slice(6)}”.`,
        );
      const sm = /^steps\.([\w-]+)\.output$/.exec(name);
      if (sm && !steps.slice(0, i).some((x) => x.id === sm[1]))
        throw new FridayError('validation', `Step ${i + 1} uses {{${name}}}, which isn't an earlier step.`);
    }
  });
  const { category: rawCategory, triggers, ...rest } = d.data;
  const category = normalizeCategory(rawCategory);
  const tids = new Set<string>();
  for (const t of triggers) {
    if (tids.has(t.id)) throw new FridayError('validation', `Two triggers use the id “${t.id}”.`);
    tids.add(t.id);
    if ((t.type === 'file' || t.type === 'git') && t.folder.includes('{{folder}}') && !d.data.folder?.trim())
      throw new FridayError(
        'validation',
        'Choose the folder this shortcut works in (“Works in folder” at the top), or pick a folder for the trigger.',
      );
  }
  // Automatic runs can't ask questions: every input needs a usable default.
  if (triggers.some((t) => t.enabled))
    for (const inp of d.data.inputs) {
      const v = inp.default ?? '';
      if (
        (inp.type === 'git_branch' && !BRANCH_RE.test(v)) ||
        (inp.type === 'choice' && !inp.options?.includes(v))
      )
        throw new FridayError(
          'validation',
          `Give “${inp.label}” a default so the shortcut can run automatically.`,
        );
    }
  return {
    ...rest,
    ...(category ? { category } : {}),
    ...(triggers.length ? { triggers: triggers as ShortcutTrigger[] } : {}),
    steps,
    inputs: d.data.inputs as ShortcutDraft['inputs'],
  };
}

/** What the user reviews: folder, inputs and steps (renaming or recolouring needs no new review). */
export const definitionHash = (d: Pick<ShortcutDraft, 'inputs' | 'steps' | 'folder'>): string =>
  createHash('sha256')
    .update(JSON.stringify({ folder: d.folder ?? '', inputs: d.inputs, steps: d.steps }))
    .digest('hex');

/** Turn Claude's loose trigger suggestion into a valid trigger (the user still reviews it in the editor). */
function draftTrigger(
  t: {
    type: ShortcutTrigger['type'];
    time?: string;
    days?: number[];
    minutes?: number;
    folder?: string;
    pattern?: string;
    branch?: string;
    remote?: boolean;
    app?: string;
  },
  id: string,
  home: string,
): ShortcutTrigger {
  const folder = (t.folder ?? '').trim().replace(/^~(?=\/|$)/, home) || '{{folder}}';
  const base = newTrigger(t.type, id, folder);
  switch (base.type) {
    case 'schedule':
      return {
        ...base,
        time: /^([01]\d|2[0-3]):[0-5]\d$/.test(t.time ?? '') ? t.time! : base.time,
        days: t.days?.filter((d) => d >= 1 && d <= 7).length
          ? [...new Set(t.days.filter((d) => d >= 1 && d <= 7))].sort()
          : base.days,
      };
    case 'interval':
      return { ...base, minutes: Math.max(15, Math.round(t.minutes ?? base.minutes)) };
    case 'file':
      return { ...base, folder, pattern: t.pattern?.trim() || '*' };
    case 'git':
      return { ...base, folder, branch: t.branch?.trim() || 'main', remote: t.remote ?? true };
    case 'app':
      return { ...base, app: (t.app ?? '').trim().slice(0, 60) };
  }
}

/** Minimal glob → RegExp: `**` any folders, `*` within a folder, `?` one character. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 'i');
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.dart_tool', '.gradle', 'Pods', '.idea', '.build']);
const BRANCH_RE = /^(?!-)(?!.*\.\.)[\w./-]{1,200}$/;

// ---------------------------------------------------------------- service

export class ShortcutService {
  private running = new Map<string, { run: ShortcutRun; ctl: AbortController; done: Promise<ShortcutRun> }>();
  private triggerVars = new Map<string, Record<string, string>>();

  constructor(
    private readonly app: FridayApp,
    private readonly desktop: DesktopHooks | null,
  ) {}

  private toShortcut(r: Row): Shortcut {
    const d = JSON.parse(String(r.definition)) as ShortcutDraft;
    return {
      ...d,
      id: String(r.id),
      trusted: r.approved_hash != null && r.approved_hash === definitionHash(d),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      lastRunAt: (r.last_run_at as string | null) ?? null,
      lastStatus: (r.last_status as Shortcut['lastStatus']) ?? null,
    };
  }

  list(): Shortcut[] {
    return (this.app.db.prepare('SELECT * FROM shortcuts ORDER BY created_at').all() as Row[]).map((r) =>
      this.toShortcut(r),
    );
  }

  get(id: string): Shortcut {
    const r = this.app.db.prepare('SELECT * FROM shortcuts WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new FridayError('not_found', 'Shortcut not found');
    return this.toShortcut(r);
  }

  find(nameOrId: string): Shortcut | null {
    const all = this.list();
    return (
      all.find((s) => s.id === nameOrId) ??
      all.find((s) => s.name.toLowerCase() === nameOrId.trim().toLowerCase()) ??
      null
    );
  }

  /** Folders a shortcut names explicitly must be ones FRIDAY may use (allowed with the folder picker). */
  private async checkFolders(d: ShortcutDraft): Promise<void> {
    const named = new Set<string>();
    if (d.folder?.trim()) named.add(d.folder.trim());
    for (const s of d.steps)
      for (const f of stepKind(s.type).fields)
        if (f.kind === 'folder') named.add(String(s.params[f.key] ?? '').trim());
    for (const inp of d.inputs) if (inp.folder) named.add(inp.folder);
    for (const t of d.triggers ?? []) if (t.type === 'file' || t.type === 'git') named.add(t.folder.trim());
    for (const p of named) {
      if (!p || p.includes('{{')) continue;
      const abs = path.resolve(p.replace(/^~(?=\/|$)/, os.homedir()));
      const real = await fs.realpath(abs).catch(() => abs);
      if (!this.app.pathGuard.isAuthorized(real)) {
        const shown = abs.replace(os.homedir(), '~');
        throw new FridayError(
          'permission',
          `${this.app.chip.name} isn't allowed to use ${shown} yet. Press “Choose…” for that folder (it opens there; use New Folder if it doesn't exist) to allow it.`,
        );
      }
    }
  }

  async save(id: string | undefined, raw: unknown): Promise<Shortcut> {
    const d = validateDraft(raw);
    await this.checkFolders(d);
    const now = nowIso();
    if (id) {
      this.get(id);
      this.app.db
        .prepare('UPDATE shortcuts SET name = ?, definition = ?, updated_at = ? WHERE id = ?')
        .run(d.name, JSON.stringify(d), now, id);
    } else {
      id = newId();
      this.app.db
        .prepare(
          'INSERT INTO shortcuts (id, name, definition, approved_hash, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)',
        )
        .run(id, d.name, JSON.stringify(d), now, now);
    }
    this.app.logger.info('system', 'shortcut.saved', `Saved shortcut “${d.name}” (${d.steps.length} steps)`, {
      id,
    });
    return this.get(id);
  }

  /** Small changes the UI makes without a new review (pinning, filing in a folder): they don't change what runs. */
  private patch(id: string, change: Partial<Pick<ShortcutDraft, 'pinned' | 'category'>>): Shortcut {
    const s = this.get(id);
    const { id: _id, trusted: _t, createdAt: _c, updatedAt: _u, lastRunAt: _l, lastStatus: _s, ...draft } = s;
    const next: ShortcutDraft = { ...draft, ...change };
    if (!next.category) delete next.category;
    this.app.db.prepare('UPDATE shortcuts SET definition = ? WHERE id = ?').run(JSON.stringify(next), id);
    return this.get(id);
  }

  setPinned(id: string, pinned: boolean): Shortcut {
    return this.patch(id, { pinned });
  }

  // ---------------------------------------------------------------- folders

  private savedFolders(): string[] {
    const v = this.app.kv.get<unknown>('shortcuts:folders');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  }

  /** Every folder: ones the user created (even if empty) plus ones shortcuts are filed in. */
  folders(): string[] {
    return expandFolders([...this.savedFolders(), ...this.list().map((s) => s.category ?? '')]);
  }

  createFolder(raw: string): string[] {
    const folder = normalizeCategory(raw);
    if (!folder) throw new FridayError('validation', 'Give the folder a name.');
    if (this.folders().length >= 200)
      throw new FridayError('validation', 'That’s a lot of folders — tidy some up first (200 max).');
    this.app.kv.set('shortcuts:folders', expandFolders([...this.savedFolders(), folder]));
    return this.folders();
  }

  /** File a shortcut in a folder ("" = no folder). */
  move(id: string, category: string): Shortcut {
    const c = normalizeCategory(category);
    if (c) this.app.kv.set('shortcuts:folders', expandFolders([...this.savedFolders(), c]));
    return this.patch(id, { category: c });
  }

  /** Rename or move a folder (with its subfolders and shortcuts). */
  renameFolder(fromRaw: string, toRaw: string): string[] {
    const from = normalizeCategory(fromRaw);
    const to = normalizeCategory(toRaw);
    if (!from) throw new FridayError('validation', 'Choose a folder.');
    if (!to) throw new FridayError('validation', 'Give the folder a name.');
    if (to === from) return this.folders();
    if (isInFolder(to, from)) throw new FridayError('validation', 'A folder can’t be moved inside itself.');
    if (this.folders().includes(to)) throw new FridayError('conflict', `There is already a folder “${to}”.`);
    this.refile(from, to);
    this.app.logger.info('system', 'shortcut.folder.renamed', `Renamed shortcut folder “${from}” to “${to}”`);
    return this.folders();
  }

  /** Remove a folder. Nothing is deleted: its shortcuts and subfolders move up into the parent folder. */
  deleteFolder(raw: string): string[] {
    const folder = normalizeCategory(raw);
    if (!folder) throw new FridayError('validation', 'Choose a folder.');
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
    this.refile(folder, parent);
    this.app.logger.info(
      'system',
      'shortcut.folder.deleted',
      `Removed shortcut folder “${folder}” (its shortcuts moved to ${parent ? `“${parent}”` : 'no folder'})`,
    );
    return this.folders();
  }

  private refile(from: string, to: string): void {
    this.app.db.transaction(() => {
      for (const s of this.list())
        if (s.category && isInFolder(s.category, from))
          this.patch(s.id, { category: reparent(s.category, from, to) });
      const kept = this.savedFolders()
        .map((f) => (isInFolder(f, from) ? reparent(f, from, to) : f))
        .filter(Boolean);
      this.app.kv.set('shortcuts:folders', expandFolders(to ? [...kept, to] : kept));
    })();
  }

  delete(id: string): void {
    if ([...this.running.values()].some((r) => r.run.shortcutId === id))
      throw new FridayError('conflict', 'Stop the running shortcut first.');
    this.app.db.prepare('DELETE FROM shortcuts WHERE id = ?').run(id);
  }

  /** The user reviewed the steps: allow them to run (any edit requires a new review). */
  trust(id: string): Shortcut {
    const s = this.get(id);
    this.app.db.prepare('UPDATE shortcuts SET approved_hash = ? WHERE id = ?').run(definitionHash(s), id);
    this.app.logger.info('approval', 'shortcut.trusted', `Reviewed and allowed shortcut “${s.name}”`, {
      steps: s.steps.map((st) => describeStep(st, s.folder, this.app.chip.name)),
    });
    return this.get(id);
  }

  runs(shortcutId?: string, limit = 20): ShortcutRun[] {
    const rows = (
      shortcutId
        ? this.app.db
            .prepare('SELECT run FROM shortcut_runs WHERE shortcut_id = ? ORDER BY started_at DESC LIMIT ?')
            .all(shortcutId, limit)
        : this.app.db.prepare('SELECT run FROM shortcut_runs ORDER BY started_at DESC LIMIT ?').all(limit)
    ) as Row[];
    const live = new Map([...this.running.values()].map((r) => [r.run.id, r.run]));
    return rows.map((r) => JSON.parse(String(r.run)) as ShortcutRun).map((r) => live.get(r.id) ?? r);
  }

  activeRuns(): ShortcutRun[] {
    return [...this.running.values()].map((r) => r.run);
  }

  /** Branch names for a 'git_branch' input (the folder must be one FRIDAY may use). */
  async branches(folderPath: string): Promise<string[]> {
    const ctx = this.toolContext(new AbortController().signal, null);
    const r = await this.app.registry.execute(
      'run_command',
      {
        program: 'git',
        args: ['branch', '--all', '--format=%(refname:short)'],
        cwd: folderPath,
        timeoutSeconds: 20,
      },
      ctx,
      async () => false,
    );
    if (r.isError) throw new FridayError('validation', `Could not list branches: ${r.content.slice(0, 200)}`);
    const out = String((r.data as { stdout?: string } | undefined)?.stdout ?? '');
    const names = out
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.endsWith('/HEAD') && l !== 'origin')
      .map((l) => l.replace(/^origin\//, ''));
    return [...new Set(names)].slice(0, 200);
  }

  cancel(runId: string): void {
    for (const r of this.running.values()) if (r.run.id === runId) r.ctl.abort();
  }

  cancelAll(): void {
    for (const r of this.running.values()) r.ctl.abort();
  }

  async waitFor(runId: string): Promise<ShortcutRun | null> {
    for (const r of this.running.values()) if (r.run.id === runId) return r.done;
    return this.runs(undefined, 200).find((r) => r.id === runId) ?? null;
  }

  private toolContext(signal: AbortSignal, taskId: string | null): ToolContext {
    return {
      taskId,
      conversationId: null,
      projectId: null,
      cwd: this.app.workspaceDir(),
      signal,
      services: this.app.toolServices(),
      ensureTask: () =>
        taskId ??
        this.app.tasks.create({ title: 'Shortcut', description: '', conversationId: null, projectId: null })
          .id,
    };
  }

  /** Start a run. Only reviewed ("trusted") shortcuts run; FRIDAY's hard limits still apply to every step. */
  start(
    id: string,
    inputValues: Record<string, string> = {},
    origin?: { label: string; vars: Record<string, string> },
  ): ShortcutRun {
    const s = this.get(id);
    if (!s.trusted)
      throw new FridayError('permission', 'Review this shortcut’s steps before running it.', {
        suggestedAction: 'Open it and choose Review & allow.',
      });
    if ([...this.running.values()].some((r) => r.run.shortcutId === id))
      throw new FridayError('conflict', `“${s.name}” is already running.`);
    const inputs: Record<string, string> = {};
    for (const inp of s.inputs) {
      const v = String(inputValues[inp.id] ?? inp.default ?? '').slice(0, 20_000);
      if (inp.type === 'choice' && inp.options?.length && !inp.options.includes(v))
        throw new FridayError('validation', `Pick one of the choices for “${inp.label}”.`);
      if (inp.type === 'git_branch' && !BRANCH_RE.test(v))
        throw new FridayError('validation', `“${v}” isn't a valid branch name.`);
      inputs[inp.id] = v;
    }
    const task = this.app.tasks.create({
      title: `⚡ ${s.name}`,
      description: s.description,
      conversationId: null,
      projectId: null,
    });
    this.app.tasks.update(task.id, { status: 'running' });
    const run: ShortcutRun = {
      id: newId(),
      shortcutId: s.id,
      shortcutName: s.name,
      status: 'running',
      inputs,
      steps: s.steps.map((st) => ({
        stepId: st.id,
        label:
          st.title || prettyVariables(describeStep(st, undefined, this.app.chip.name), s.steps, s.inputs),
        status: 'pending',
        output: null,
        error: null,
        startedAt: null,
        finishedAt: null,
      })),
      output: null,
      outputIsPath: false,
      taskId: task.id,
      startedAt: nowIso(),
      finishedAt: null,
      ...(origin ? { trigger: origin.label } : {}),
    };
    if (origin) this.triggerVars.set(run.id, origin.vars);
    this.app.db
      .prepare('INSERT INTO shortcut_runs (id, shortcut_id, status, run, started_at) VALUES (?, ?, ?, ?, ?)')
      .run(run.id, s.id, run.status, JSON.stringify(run), run.startedAt);
    const ctl = new AbortController();
    const endJob = this.app.monitor.begin({ kind: 'chat', title: `⚡ ${s.name}` });
    const done = this.execute(s, run, ctl.signal).finally(() => {
      endJob();
      this.running.delete(run.id);
      this.triggerVars.delete(run.id);
    });
    this.running.set(run.id, { run, ctl, done });
    this.app.logger.info(
      'system',
      'shortcut.started',
      `Running shortcut “${s.name}”`,
      { inputs: redact(JSON.stringify(inputs)) },
      task.id,
    );
    this.emit(run);
    return run;
  }

  private emit(run: ShortcutRun): void {
    this.app.emitEvent({ type: 'shortcut_run', run: JSON.parse(JSON.stringify(run)) as ShortcutRun });
  }

  private persist(run: ShortcutRun): void {
    this.app.db
      .prepare('UPDATE shortcut_runs SET status = ?, run = ?, finished_at = ? WHERE id = ?')
      .run(run.status, JSON.stringify(run), run.finishedAt, run.id);
  }

  private async execute(s: Shortcut, run: ShortcutRun, signal: AbortSignal): Promise<ShortcutRun> {
    const outputs: Record<string, string> = {};
    let previous = '';
    let failed = false;
    const ctx = this.toolContext(signal, run.taskId);
    for (let i = 0; i < s.steps.length; i++) {
      const step = s.steps[i]!;
      const res = run.steps[i]!;
      if (signal.aborted) {
        res.status = 'cancelled';
        continue;
      }
      if (failed) {
        res.status = 'skipped';
        continue;
      }
      res.status = 'running';
      res.startedAt = nowIso();
      this.emit(run);
      try {
        const scope = {
          inputs: run.inputs,
          outputs,
          previous,
          shortcut: s.name,
          folder: s.folder,
          trigger: this.triggerVars.get(run.id),
        };
        const out = (await this.runStep(s, step, scope, ctx, signal)).trim();
        res.output = out ? redact(out).slice(0, 20_000) : null;
        res.status = 'done';
        outputs[step.id] = out;
        if (out) previous = out;
      } catch (err) {
        const fe = toFridayError(err);
        res.status = isCancelled(err) || signal.aborted ? 'cancelled' : 'failed';
        res.error = redact(fe.message).slice(0, 2000);
        outputs[step.id] = err instanceof StepFailedWithOutput ? err.output : '';
        if (err instanceof StepFailedWithOutput) {
          res.output = redact(err.output).slice(0, 20_000);
          previous = err.output;
        }
        if (res.status === 'failed' && !step.continueOnError) failed = true;
      }
      res.finishedAt = nowIso();
      this.persist(run);
      this.emit(run);
    }
    run.status = signal.aborted ? 'cancelled' : failed ? 'failed' : 'completed';
    run.finishedAt = nowIso();
    const last = [...run.steps].reverse().find((r) => r.status === 'done' && r.output);
    run.output = last?.output ?? null;
    run.outputIsPath =
      !!run.output &&
      path.isAbsolute(run.output) &&
      !run.output.includes('\n') &&
      !!(await fs.stat(run.output).catch(() => null));
    this.persist(run);
    this.app.db
      .prepare('UPDATE shortcuts SET last_run_at = ?, last_status = ? WHERE id = ?')
      .run(run.finishedAt, run.status, s.id);
    const failedStep = run.steps.find((r) => r.status === 'failed');
    this.app.tasks.update(run.taskId!, {
      status: run.status === 'completed' ? 'completed' : run.status === 'cancelled' ? 'cancelled' : 'failed',
      progress: 1,
      finalReport: run.steps
        .map((r, k) => `${k + 1}. ${r.label} — ${r.status}${r.error ? `: ${r.error}` : ''}`)
        .join('\n'),
      error: failedStep
        ? { category: 'tool', message: failedStep.error ?? 'Step failed', retryable: true }
        : null,
    });
    this.app.logger[run.status === 'failed' ? 'warn' : 'info'](
      'system',
      'shortcut.finished',
      `Shortcut “${s.name}” ${run.status}`,
      { output: run.output?.slice(0, 300) },
      run.taskId,
    );
    const link = { route: 'shortcuts' as const, id: s.id };
    if (run.status === 'failed')
      this.app.notifyUser(
        `⚡ ${s.name} failed`,
        failedStep ? `${failedStep.label}: ${failedStep.error}` : 'A step failed.',
        link,
      );
    else if (run.status === 'completed' && s.notifyOnFinish)
      this.app.notifyUser(`⚡ ${s.name} finished`, run.output ?? 'All steps completed.', link);
    this.emit(run);
    return run;
  }

  private async runStep(
    s: Shortcut,
    step: ShortcutStep,
    scope: Parameters<typeof fillVariables>[1],
    ctx: ToolContext,
    signal: AbortSignal,
  ): Promise<string> {
    const p = step.params;
    const fill = (v: unknown) => fillVariables(String(v ?? ''), scope);
    const tool = async (name: string, input: unknown) => {
      // Reviewed shortcut: actions the policy would ask about are allowed; policy denials still apply.
      const r = await this.app.registry.execute(name, input, ctx, async () => true);
      if (r.isError) throw new FridayError('tool', r.content.replace(/^Error: /, '').slice(0, 1500));
      return r;
    };
    const desktop = () => {
      if (!this.desktop) throw new FridayError('internal', 'This step needs the FRIDAY app window.');
      return this.desktop;
    };

    switch (step.type) {
      case 'ask_claude': {
        const conv = this.app.conversations.create(`⚡ ${s.name}`);
        const skills: Array<{ id: string; name: string }> = [];
        for (const sid of (p.skillIds as string[]) ?? []) {
          const sk = await this.app.skills.get(sid).catch(() => null);
          if (sk?.enabled) skills.push({ id: sk.id, name: sk.name });
        }
        const { runId, done } = this.app.engine.send({
          conversationId: conv.id,
          text: fill(p.prompt),
          skills,
        });
        const onAbort = () => this.app.engine.stop(runId);
        signal.addEventListener('abort', onAbort, { once: true });
        try {
          await done;
        } finally {
          signal.removeEventListener('abort', onAbort);
        }
        if (signal.aborted) throw new CancelledError();
        const reply = [...this.app.conversations.messages(conv.id)]
          .reverse()
          .find((m) => m.role === 'assistant');
        if (!reply || reply.status !== 'complete')
          throw new FridayError(
            'provider',
            reply?.error?.message ?? `${this.app.chip.name} could not answer.`,
          );
        return reply.text;
      }
      case 'notify': {
        const title = fill(p.title).slice(0, 200);
        const body = fill(p.message).slice(0, 2000);
        this.app.notifyUser(title, body, { route: 'shortcuts', id: s.id });
        return '';
      }
      case 'copy': {
        const text = fill(p.text);
        await desktop().writeClipboard(text);
        return text;
      }
      case 'read_clipboard': {
        const text = await desktop().readClipboard();
        if (!text.trim())
          throw new FridayError('validation', 'The clipboard has no text. Copy something first.');
        return text;
      }
      case 'open': {
        const target = fill(p.target).trim();
        if (/^https?:\/\//i.test(target)) {
          await desktop().openExternal(target);
          return target;
        }
        const abs = path.resolve(target.replace(/^~(?=\/|$)/, os.homedir()));
        if (!(await fs.stat(abs).catch(() => null)))
          throw new FridayError('not_found', `Nothing to open at ${target}`);
        await desktop().openPath(abs);
        return abs;
      }
      case 'speak': {
        const text = fill(p.text);
        if (!this.app.speak(text, true))
          throw new FridayError('config', 'Speech isn’t available on this Mac.');
        return '';
      }
      case 'wait': {
        const ms = Math.min(3600, Number(p.seconds) || 1) * 1000;
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, ms);
          signal.addEventListener('abort', () => (clearTimeout(t), reject(new CancelledError())), {
            once: true,
          });
        });
        return '';
      }
      case 'save_note': {
        await tool('daily_note', { note: fill(p.text).slice(0, 1000) });
        return '';
      }
      case 'find_file': {
        const c = await this.app.pathGuard.check(fill(p.folder), this.app.workspaceDir());
        if (!c.exists) throw new FridayError('not_found', `Folder not found: ${p.folder}`);
        const re = globToRegExp(fill(p.pattern).replace(/^\.?\//, ''));
        let best: { file: string; mtime: number } | null = null;
        let seen = 0;
        const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
          if (depth > 12 || seen > 50_000 || signal.aborted) return;
          for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
            seen++;
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) {
              if (!SKIP_DIRS.has(e.name)) await walk(path.join(dir, e.name), r, depth + 1);
            } else if (e.isFile() && re.test(r)) {
              const st = await fs.stat(path.join(dir, e.name)).catch(() => null);
              if (st && (!best || st.mtimeMs > best.mtime))
                best = { file: path.join(dir, e.name), mtime: st.mtimeMs };
            }
          }
        };
        await walk(c.resolved, '', 0);
        const found = best as { file: string; mtime: number } | null;
        if (!found) throw new FridayError('not_found', `No file matching ${p.pattern} in ${p.folder}`);
        return found.file;
      }
      case 'reveal': {
        const target = path.resolve(
          fill(p.path)
            .trim()
            .replace(/^~(?=\/|$)/, os.homedir()),
        );
        if (!(await fs.stat(target).catch(() => null)))
          throw new FridayError('not_found', `Not found: ${target}`);
        desktop().revealPath(target);
        return target;
      }
      case 'git': {
        const folderPath = fill(p.folder);
        const branch = fill(p.branch).trim();
        const args =
          p.action === 'stash'
            ? [
                'stash',
                'push',
                '--include-untracked',
                '-m',
                `FRIDAY shortcut “${s.name}” ${new Date().toISOString().slice(0, 16)}`,
              ]
            : p.action === 'switch'
              ? ['switch', branch]
              : p.action === 'pull'
                ? ['pull', '--ff-only']
                : p.action === 'fetch'
                  ? ['fetch', '--prune']
                  : ['status', '--short', '--branch'];
        if (p.action === 'switch' && !BRANCH_RE.test(branch))
          throw new FridayError('validation', `“${branch}” isn't a valid branch name.`);
        const r = await tool('run_command', { program: 'git', args, cwd: folderPath, timeoutSeconds: 600 });
        const d = r.data as { stdout?: string; stderr?: string } | undefined;
        return `${d?.stdout ?? ''}${d?.stderr ? `\n${d.stderr}` : ''}`.trim();
      }
      case 'command': {
        const args = ((p.args as string[]) ?? []).map((a) => {
          const v = fill(a);
          // A value typed at run time must not turn into an option flag (e.g. "--force").
          if (a !== v && v.startsWith('-') && !a.startsWith('-'))
            throw new FridayError('validation', `An input value can't start with “-”: ${v.slice(0, 40)}`);
          return v;
        });
        const r = await this.app.registry.execute(
          'run_command',
          {
            program: fill(p.program),
            args,
            cwd: fill(p.folder),
            timeoutSeconds: (Number(p.timeoutMinutes) || 30) * 60,
          },
          ctx,
          async () => true,
        );
        const d = r.data as { stdout?: string; stderr?: string; exitCode?: number | null } | undefined;
        const out = String(d?.stdout ?? '').trim();
        if (!r.isError) return out;
        // It ran but failed (e.g. some tests failed): keep what it printed, so later steps
        // ("continue if this fails") can still use it, e.g. to write a test report.
        if (typeof d?.exitCode === 'number') {
          const text = [out, String(d.stderr ?? '').trim()].filter(Boolean).join('\n\n');
          throw new StepFailedWithOutput(
            `${fill(p.program)} exited with code ${d.exitCode}`,
            `${text}\n\n[exit code ${d.exitCode}]`.trim(),
          );
        }
        throw new FridayError('tool', r.content.replace(/^Error: /, '').slice(0, 1500));
      }
    }
  }

  // ---------------------------------------------------------------- AI drafting

  /** Ask Claude to draft a shortcut from a description. Returned unsaved, for the user to edit and review. */
  async draft(description: string): Promise<ShortcutDraft> {
    const status = await this.app.providerStatus();
    if (!status.configured)
      throw new FridayError('credentials', 'Drafting with AI needs a Claude connection (Settings → AI).');
    const catalog = STEP_KINDS.map(
      (k) =>
        `- ${k.type}: ${k.description} Params: ${k.fields.map((f) => `${f.key}${f.required ? '' : '?'} (${f.kind}${f.options ? `: ${f.options.map((o) => o.value).join('|')}` : ''})`).join(', ') || 'none'}`,
    ).join('\n');
    const skills = (await this.app.skills.list())
      .filter((x) => x.enabled)
      .map((x) => `${x.id} (${x.name})`)
      .join(', ');
    const existingFolders = this.folders();
    const Schema = z.object({
      name: z.string(),
      description: z.string(),
      category: z.string(),
      folder: z.string(),
      icon: z.string(),
      inputs: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          type: z.enum(['text', 'choice', 'git_branch']),
          default: z.string().optional(),
          options: z.array(z.string()).optional(),
        }),
      ),
      steps: z.array(
        z.object({ id: z.string(), type: z.string(), title: z.string().optional(), paramsJson: z.string() }),
      ),
      triggers: z.array(
        z.object({
          type: z.enum(['schedule', 'interval', 'file', 'git', 'app']),
          time: z.string().optional(),
          days: z.array(z.number()).optional(),
          minutes: z.number().optional(),
          folder: z.string().optional(),
          pattern: z.string().optional(),
          branch: z.string().optional(),
          remote: z.boolean().optional(),
          app: z.string().optional(),
        }),
      ),
    });
    const out = await this.app.provider.generateStructuredOutput(
      {
        model: this.app.settings.get().ai.model,
        system: `You design FRIDAY Shortcuts: a named button that runs steps in order. Available step types:\n${catalog}\nAvailable skill ids for ask_claude.skillIds: ${skills}.\nVariables: {{input.<id>}}, {{steps.<stepId>.output}}, {{previous}}, {{date}}, {{time}}. Step ids are short like s1, s2. If the user names the project/working folder, put its absolute path in the folder field and use "{{folder}}" as the folder param of steps that work in it (otherwise leave the folder field empty and still use "{{folder}}"). Other folders the user names (e.g. a destination in Downloads) are written as absolute paths, expanding ~ to the home folder. To put a file somewhere, use command steps: mkdir -p <dir>, then mv or cp <file> <dir>/, and end with find_file in that directory so the result is the final path. Prefer everyday steps; use git/command only when the user asks for developer work. An ask_claude step is a full assistant turn with tools (read files, git_diff, git_log, search, run safe commands in allowed folders), so work like reviewing a branch, explaining a project or checking logs is ONE ask_claude step whose prompt names the folder ({{folder}}), what to inspect (e.g. git_diff ref base...branch), what not to change, and the format of the answer; follow it with copy/notify/save_note steps that use its output. Put each step's params in paramsJson as a JSON object string. Category is the shortcut's place in the user's shortcut folders (a path like "Work/Android"); ${existingFolders.length ? `pick the best of their folders: ${existingFolders.slice(0, 80).join(', ')} — or ` : ''}suggest a short one, or leave it empty. Triggers make it run by itself (leave empty unless the user says when): schedule {time "HH:MM", days ISO 1=Mon…7=Sun}, interval {minutes ≥ 15}, file {folder, pattern like *.apk} for a new file in a folder, git {folder, branch, remote true to watch origin} for new commits, app {app name like "Android Studio"} when an app opens. Steps can use {{trigger.file}}, {{trigger.name}}, {{trigger.branch}}, {{trigger.commit}}, {{trigger.message}}, {{trigger.app}}. Icon is one of: Zap, Rocket, Hammer, Smartphone, SpellCheck, Languages, CalendarCheck, Sun, Coffee, Mail, FileText, Music, Briefcase, Heart, Star, Workflow, GitBranch.`,
        messages: [
          {
            role: 'user',
            content: [{ type: 'text', text: `Create a shortcut that does this: ${description}` }],
          },
        ],
        maxTokens: 3000,
        effort: 'low',
      },
      Schema,
    );
    const steps: ShortcutStep[] = [];
    for (const st of out.steps.slice(0, 20)) {
      if (!STEP_KINDS.some((k) => k.type === st.type)) continue;
      let params: Record<string, unknown> = {};
      try {
        params = JSON.parse(st.paramsJson) as Record<string, unknown>;
      } catch {
        /* keep empty */
      }
      steps.push({
        id: /^[a-zA-Z][\w-]{0,40}$/.test(st.id) ? st.id : `s${steps.length + 1}`,
        type: st.type as ShortcutStep['type'],
        ...(st.title ? { title: st.title.slice(0, 120) } : {}),
        params,
      });
    }
    const home = os.homedir();
    const folderGuess = out.folder.trim().replace(/^~(?=\/|$)/, home);
    return {
      name: out.name.slice(0, 80) || 'New shortcut',
      description: out.description.slice(0, 300),
      ...(folderGuess && path.isAbsolute(folderGuess) ? { folder: folderGuess } : {}),
      icon: out.icon,
      color: '#22d3ee',
      inputs: out.inputs
        .filter((i) => /^[a-zA-Z][\w-]{0,40}$/.test(i.id))
        .slice(0, 10)
        .map((i) => ({ ...i, label: i.label.slice(0, 120) })),
      steps,
      notifyOnFinish: true,
      pinned: false,
      ...(normalizeCategory(out.category) ? { category: normalizeCategory(out.category) } : {}),
      ...(out.triggers.length
        ? { triggers: out.triggers.slice(0, 5).map((t, i) => draftTrigger(t, `t${i + 1}`, home)) }
        : {}),
    };
  }
}

/** A command that ran but failed; `output` is what it printed. */
class StepFailedWithOutput extends FridayError {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super('tool', message);
  }
}
