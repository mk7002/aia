import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { IpcChannel, IpcRequest, IpcResponse } from '@shared/ipc';
import type { Message } from '@shared/types';
import { CLAUDE_CODE_CHOICES, CLAUDE_MODEL_ID, encodeModelChoice } from '@shared/models';
import { FridayError } from '../core/errors';
import { expandHome } from '../core/paths';
import { atomicWrite } from '../core/util';
import { redact } from '../core/redact';
import type { FridayApp } from '../services/app';
import { isInside } from '../security/pathGuard';
import { ENTITY_TYPES, KNOWLEDGE_CATEGORIES } from '@shared/knowledge';
import { SLACK_APP_MANIFEST } from '../workday/slack';

const WORK_STATUSES = ['new', 'in_progress', 'waiting', 'blocked', 'completed', 'cancelled'] as const;
import type { ChipService } from '../chips/chipService';
import { renameConversation, suggestTitle } from '../chat/conversationTitles';

/** Native capabilities supplied by the Electron shell (stubbed in tests). */
export interface ShellDeps {
  selectDirectory(title?: string, defaultPath?: string): Promise<string | null>;
  /** Native "Use this folder?" dialog for a pasted path (so the renderer alone can't authorize one). */
  confirmDirectory?(title: string, dir: string): Promise<'use' | 'browse' | 'cancel'>;
  selectFiles(): Promise<string[]>;
  selectArchive(): Promise<string | null>;
  openPath(p: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  /** Put text on the system clipboard (write only; FRIDAY never reads it from the renderer). */
  writeClipboard?(text: string): void;
  setDataDir(p: string): Promise<void>;
  /** Restart FRIDAY (used after changing the data folder). */
  relaunch(): void;
  /** Pick an import source: a claude.ai export (.zip/.json/folder) or the ~/.claude folder. */
  selectImportSource?(source: 'claude.ai' | 'claude-code'): Promise<string | null>;
  /** Show/hide/toggle the Quick Ask HUD window. */
  quickAsk?(show?: boolean): void;
  /** Bring the main window forward, optionally opening a conversation. */
  showMain?(conversationId?: string): void;
  /** A notification banner was clicked or dismissed. */
  banner?(action: 'click' | 'close', id: string): void;
  /** Open Finder with a file selected. */
  showItemInFolder?(p: string): void;
}

const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const text = (max: number) => z.string().max(max);
const kind = z.enum(['preference', 'fact', 'decision', 'command', 'convention', 'context']);
const anyPath = z.string().min(1).max(4096);
const none = z.undefined().or(z.null()).optional();

const deepPartialSettings = z
  .object({
    ai: z.record(z.string(), z.unknown()).optional(),
    memory: z.record(z.string(), z.unknown()).optional(),
    workspace: z.record(z.string(), z.unknown()).optional(),
    permissions: z.record(z.string(), z.unknown()).optional(),
    agent: z.record(z.string(), z.unknown()).optional(),
    appearance: z.record(z.string(), z.unknown()).optional(),
    logs: z.record(z.string(), z.unknown()).optional(),
    backup: z.record(z.string(), z.unknown()).optional(),
    experience: z.record(z.string(), z.unknown()).optional(),
    sync: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const activityQuery = z
  .object({
    search: text(200).optional(),
    category: z.enum(['provider', 'tool', 'file', 'permission', 'project', 'memory', 'task', 'system', 'approval', 'backup']).optional(),
    level: z.enum(['debug', 'info', 'warn', 'error']).optional(),
    taskId: id.optional(),
    limit: z.number().int().min(1).max(5000).optional(),
    before: text(40).optional(),
  })
  .strict();

/** Request schemas for every channel. Requests that fail validation never reach a handler. */
export const SCHEMAS: { [C in IpcChannel]: z.ZodType<unknown> } = {
  'app:info': none,
  'app:dashboard': none,
  'app:toolchains': none,
  'app:openPath': z.object({ path: anyPath }).strict(),
  'app:selectDirectory': z.object({ title: text(200).optional(), path: anyPath.optional() }).strict(),
  'app:selectFiles': none,
  'app:openExternal': z.object({ url: z.string().url().max(4096) }).strict(),
  'app:copy': z.object({ text: z.string().max(2_000_000) }).strict(),
  'app:diagnostics': none,
  'usage:summary': none,
  'system:vitals': none,
  'briefing:get': none,
  'voice:speak': z.object({ text: z.string().min(1).max(50_000) }).strict(),
  'voice:stop': none,
  'voice:voices': none,
  'voice:status': none,
  'voice:setKey': z.object({ key: z.string().max(400) }).strict(),
  'routines:list': none,
  'routines:create': z.object({ kind: z.enum(['reminder', 'prompt']), title: z.string().min(1).max(200), prompt: z.string().max(4000).optional(), at: z.string().min(10).max(40), repeat: z.enum(['none', 'hourly', 'daily', 'weekdays', 'weekly']) }).strict(),
  'routines:setEnabled': z.object({ id, enabled: z.boolean() }).strict(),
  'routines:delete': z.object({ id }).strict(),
  'window:quickAsk': z.object({ show: z.boolean().optional() }).strict(),
  'window:showMain': z.object({ conversationId: id.optional() }).strict(),
  'banner:click': z.object({ id }).strict(),
  'banner:close': z.object({ id }).strict(),
  'usage:conversation': z.object({ conversationId: id }).strict(),
  'settings:get': none,
  'settings:update': deepPartialSettings,
  'data:inspectFolder': z.object({ path: anyPath }).strict(),
  'data:relocate': z.object({ path: anyPath, mode: z.enum(['copy', 'switch']) }).strict(),
  'provider:status': none,
  'provider:refreshStatus': none,
  'provider:setApiKey': z.object({ apiKey: z.string().min(1).max(500) }).strict(),
  'provider:removeApiKey': none,
  'provider:test': none,
  'provider:listModels': none,
  'chat:listConversations': z.object({ limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).optional(), search: text(200).optional() }).strict(),
  'chat:getMessages': z.object({ conversationId: id }).strict(),
  'chat:createConversation': z.object({ title: text(200).optional(), projectId: id.nullable().optional() }).strict(),
  'chat:renameConversation': z.object({ id, title: z.string().max(500) }).strict(),
  'chat:suggestTitle': z.object({ id }).strict(),
  'chat:setProject': z.object({ id, projectId: id.nullable() }).strict(),
  'chat:setModel': z.object({ id, model: z.string().trim().min(1).max(100).nullable() }).strict(),
  'chat:models': none,
  'chat:deleteConversation': z.object({ id }).strict(),
  'chat:exportConversation': z.object({ id, format: z.enum(['markdown', 'json']) }).strict(),
  'chat:send': z.object({ conversationId: id, text: z.string().min(1).max(200_000), projectId: id.nullable().optional(), attachments: z.array(anyPath).max(10).optional(), skillIds: z.array(z.string().regex(/^[a-z0-9-]+$/).max(80)).max(5).optional() }).strict(),
  'chat:retry': z.object({ conversationId: id }).strict(),
  'chat:stop': z.object({ runId: id.optional() }).strict(),
  'chat:searchMessages': z.object({ query: z.string().min(1).max(500), limit: z.number().int().min(1).max(100).optional() }).strict(),
  'approval:list': z.object({ status: z.literal('pending').optional() }).strict(),
  'approval:resolve': z.object({ id, approved: z.boolean(), always: z.boolean().optional() }).strict(),
  'permissions:rules': z.object({ remove: id.optional() }).strict(),
  'tasks:list': z.object({ status: text(30).optional(), limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).optional() }).strict(),
  'tasks:get': z.object({ id }).strict(),
  'tasks:cancel': z.object({ id }).strict(),
  'memory:list': z.object({ includeSuperseded: z.boolean().optional(), search: text(500).optional() }).strict(),
  'memory:save': z.object({ content: z.string().min(1).max(1000), kind, projectId: id.nullable().optional(), replaces: id.optional() }).strict(),
  'memory:update': z.object({ id, content: z.string().min(1).max(1000), kind: kind.optional() }).strict(),
  'memory:delete': z.object({ id }).strict(),
  'memory:search': z.object({ query: z.string().min(1).max(500), limit: z.number().int().min(1).max(100).optional() }).strict(),
  'memory:listFiles': none,
  'memory:readFile': z.object({ path: z.string().min(1).max(500) }).strict(),
  'memory:writeFile': z.object({ path: z.string().min(1).max(500), content: z.string().max(2_000_000) }).strict(),
  'memory:consolidate': none,
  'memory:reindex': none,
  'memory:approve': z.object({ id }).strict(),
  'import:selectSource': z.object({ source: z.enum(['claude.ai', 'claude-code']) }).strict(),
  'import:preview': z.object({ source: z.enum(['claude.ai', 'claude-code']), path: anyPath }).strict(),
  'import:run': z.object({ source: z.enum(['claude.ai', 'claude-code']), path: anyPath, conversations: z.boolean(), knowledge: z.boolean() }).strict(),
  'import:status': none,
  'import:distill': z.object({ limit: z.number().int().min(1).max(5000) }).strict(),
  'import:cancel': none,
  'sync:status': none,
  'claude:activity': none,
  'challenges:list': z.object({ includeArchived: z.boolean().optional() }).strict().optional().or(none),
  'challenges:save': z.object({ id: id.optional(), challenge: z.record(z.string(), z.unknown()) }).strict(),
  'challenges:delete': z.object({ id }).strict(),
  'challenges:archive': z.object({ id, archived: z.boolean() }).strict(),
  'challenges:duplicate': z.object({ id }).strict(),
  'challenges:checkIn': z.object({ id, day: z.string().max(10), status: z.enum(['done', 'failed', 'skipped']).nullable(), value: z.number().nullable().optional(), note: z.string().max(500).optional() }).strict(),
  'challenges:addValue': z.object({ id, day: z.string().max(10), amount: z.number().min(-1e9).max(1e9) }).strict(),
  'challenges:plan': z.object({ goal: z.string().trim().min(3).max(1000) }).strict(),
  'challenges:coach': z.object({ id: id.optional() }).strict(),
  'shortcuts:list': none,
  'shortcuts:save': z.object({ id: id.optional(), shortcut: z.record(z.string(), z.unknown()) }).strict(),
  'shortcuts:delete': z.object({ id }).strict(),
  'shortcuts:trust': z.object({ id }).strict(),
  'shortcuts:pin': z.object({ id, pinned: z.boolean() }).strict(),
  'shortcuts:move': z.object({ id, folder: z.string().max(300) }).strict(),
  'shortcuts:folders': none,
  'daily:get': z.object({ limit: z.number().int().min(1).max(200).optional() }).strict().optional().or(none),
  'daily:generate': z.object({ kind: z.enum(['standup', 'wrapup']) }).strict(),
  'daily:settings': z
    .object({
      standup: z.object({ enabled: z.boolean(), time: z.string().max(5), days: z.array(z.number().int()).max(7) }).partial().strict().optional(),
      wrapup: z.object({ enabled: z.boolean(), time: z.string().max(5), days: z.array(z.number().int()).max(7) }).partial().strict().optional(),
    })
    .strict(),
  'daily:answer': z.object({ id, text: z.string().max(1000) }).strict(),
  'engineering:list': none,
  'connectors:list': z.object({ refresh: z.boolean().optional() }).strict(),
  'connectors:setEnabled': z.object({ id: z.string().min(1).max(600), enabled: z.boolean() }).strict(),
  'workday:status': none,
  'workday:connectSlack': z.object({ token: z.string().min(10).max(300) }).strict(),
  'workday:disconnectSlack': none,
  'workday:setGoogleClient': z.object({ clientId: z.string().max(300), clientSecret: z.string().max(300) }).strict(),
  'workday:connectGoogle': none,
  'workday:disconnectGoogle': none,
  'workday:sync': none,
  'workday:briefing': z.object({ withSummary: z.boolean().optional() }).strict(),
  'workday:endOfDay': z.object({ withSummary: z.boolean().optional() }).strict(),
  'workday:tasks': z.object({ status: z.array(z.enum(WORK_STATUSES)).max(6).optional(), review: z.array(z.enum(['proposed', 'confirmed', 'dismissed'])).max(3).optional(), source: z.enum(['slack', 'meet']).optional(), person: z.string().max(100).optional(), priority: z.enum(['high', 'normal', 'low']).optional(), since: z.string().max(40).optional(), until: z.string().max(40).optional() }).strict(),
  'workday:updateTask': z.object({ id, review: z.enum(['proposed', 'confirmed', 'dismissed']).optional(), status: z.enum(WORK_STATUSES).optional(), title: z.string().min(1).max(200).optional(), description: z.string().max(2000).optional(), deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), priority: z.enum(['high', 'normal', 'low']).optional(), clearFlag: z.enum(['deadline_conflict', 'maybe_done', 'reassigned']).optional() }).strict(),
  'workday:meetings': z.object({ since: z.string().max(40).optional(), until: z.string().max(40).optional() }).strict(),
  'workday:messages': z.object({ since: z.string().max(40).optional(), onlyMine: z.boolean().optional() }).strict(),
  'workday:items': z.object({ kinds: z.array(z.enum(['decision', 'blocker', 'dependency', 'question', 'discussion'])).max(5).optional(), since: z.string().max(40).optional() }).strict(),
  'workday:search': z.object({ question: z.string().min(2).max(500), withAnswer: z.boolean().optional() }).strict(),
  'workday:deleteData': none,
  'workday:draftReply': z.object({ id }).strict(),
  'workday:toChat': z.object({ id }).strict(),
  'workday:slackManifest': none,
  'knowledge:stats': none,
  'knowledge:query': z.object({ text: z.string().min(1).max(2000), projectId: id.nullable().optional(), types: z.array(z.enum(ENTITY_TYPES)).max(20).optional(), categories: z.array(z.enum(KNOWLEDGE_CATEGORIES)).max(8).optional(), since: z.string().max(40).optional(), until: z.string().max(40).optional(), limit: z.number().int().min(1).max(50).optional(), expand: z.boolean().optional() }).strict(),
  'knowledge:list': z.object({ types: z.array(z.enum(ENTITY_TYPES)).max(20).optional(), categories: z.array(z.enum(KNOWLEDGE_CATEGORIES)).max(8).optional(), projectId: id.nullable().optional(), since: z.string().max(40).optional(), until: z.string().max(40).optional(), flagged: z.enum(['duplicate', 'conflict', 'outdated', 'undocumented']).optional(), includeArchived: z.boolean().optional(), limit: z.number().int().min(1).max(500).optional(), offset: z.number().int().min(0).optional() }).strict(),
  'knowledge:entity': z.object({ id, limit: z.number().int().min(1).max(300).optional() }).strict(),
  'knowledge:timeline': z.object({ projectId: id.nullable().optional(), types: z.array(z.enum(ENTITY_TYPES)).max(20).optional(), since: z.string().max(40).optional(), until: z.string().max(40).optional(), granularity: z.enum(['day', 'month']).optional() }).strict(),
  'knowledge:update': z.object({ id, name: z.string().min(1).max(300).optional(), summary: z.string().max(4000).optional(), category: z.enum(KNOWLEDGE_CATEGORIES).nullable().optional(), confidence: z.number().min(0).max(1).optional() }).strict(),
  'knowledge:delete': z.object({ id }).strict(),
  'knowledge:restore': z.object({ versionId: id }).strict(),
  'knowledge:dismiss': z.object({ id, flag: z.enum(['duplicate', 'conflict', 'outdated', 'undocumented']) }).strict(),
  'knowledge:promote': z.object({ id }).strict(),
  'knowledge:rebuild': none,
  'knowledge:consolidate': none,
  'knowledge:extract': z.object({ taskId: id.optional(), conversationId: id.optional(), force: z.boolean().optional() }).strict(),
  'engineering:get': z.object({ id }).strict(),
  'engineering:rollback': z.object({ id }).strict(),
  'engineering:resume': z.object({ id }).strict(),
  'engineering:stop': z.object({ id }).strict(),
  'shortcuts:automations': z.object({ paused: z.boolean().optional() }).strict().optional().or(none),
  'shortcuts:createFolder': z.object({ folder: z.string().max(300) }).strict(),
  'shortcuts:renameFolder': z.object({ from: z.string().max(300), to: z.string().max(300) }).strict(),
  'shortcuts:deleteFolder': z.object({ folder: z.string().max(300) }).strict(),
  'shortcuts:run': z.object({ id, inputs: z.record(z.string().max(60), z.string().max(20_000)).optional() }).strict(),
  'shortcuts:cancel': z.object({ runId: id }).strict(),
  'shortcuts:runs': z.object({ shortcutId: id.optional() }).strict(),
  'shortcuts:branches': z.object({ folder: anyPath }).strict(),
  'shortcuts:pickFolder': z.object({ defaultPath: anyPath.optional(), path: anyPath.optional() }).strict().optional().or(none),
  'shortcuts:reveal': z.object({ path: anyPath }).strict(),
  'shortcuts:draft': z.object({ description: z.string().trim().min(3).max(2000) }).strict(),
  'claude:checkLimits': none,
  'sync:run': z.object({ source: z.enum(['claude.ai', 'claude-code', 'all']) }).strict(),
  'backup:create': z.object({ scope: z.enum(['full', 'memory']) }).strict(),
  'backup:validate': z.object({ path: anyPath }).strict(),
  'backup:restore': z.object({ path: anyPath }).strict(),
  'backup:selectArchive': none,
  'backup:autoStatus': none,
  'backup:runAuto': none,

  'projects:list': none,
  'projects:get': z.object({ id }).strict(),
  'projects:add': z.object({ path: anyPath, name: text(100).optional() }).strict(),
  'projects:update': z
    .object({
      id,
      patch: z
        .object({
          name: z.string().min(1).max(100).optional(),
          description: text(2000).optional(),
          buildCommands: z.array(text(500)).max(20).optional(),
          testCommands: z.array(text(500)).max(20).optional(),
          status: z.enum(['active', 'archived']).optional(),
          excludes: z.array(z.string().min(1).max(200)).max(200).optional(),
        })
        .strict(),
    })
    .strict(),
  'projects:remove': z.object({ id }).strict(),
  'projects:reindex': z.object({ id }).strict(),
  'skills:list': z.object({ search: text(200).optional() }).strict(),
  'skills:get': z.object({ id: z.string().regex(/^[a-z0-9-]+$/).max(80) }).strict(),
  'skills:save': z.object({ id: z.string().regex(/^[a-z0-9-]+$/).max(80).optional(), body: z.string().min(10).max(200_000) }).strict(),
  'skills:setEnabled': z.object({ id: z.string().regex(/^[a-z0-9-]+$/).max(80), enabled: z.boolean() }).strict(),
  'activity:list': activityQuery,
  'activity:export': activityQuery,
  'chips:list': none,
  'chips:create': z.object({ name: z.string().min(1).max(40), description: text(500).optional(), location: anyPath.optional(), copyUserProfile: z.boolean().optional(), accent: z.enum(['cyan', 'blue', 'violet']).optional() }).strict(),
  'chips:load': z.object({ path: anyPath }).strict(),
  'chips:duplicate': z.object({ path: anyPath, name: z.string().min(1).max(40) }).strict(),
  'chips:rename': z.object({ name: z.string().min(1).max(40), description: text(500).optional() }).strict(),
  'chips:addExisting': z.object({ path: anyPath }).strict(),
  'chips:import': z.object({ archive: anyPath, name: z.string().min(1).max(40).optional() }).strict(),
  'chips:remove': z.object({ path: anyPath }).strict(),
};

type Handlers = { [C in IpcChannel]: (req: IpcRequest<C>) => Promise<IpcResponse<C>> | IpcResponse<C> };

function conversationMarkdown(title: string, messages: Message[], assistant = 'FRIDAY'): string {
  const lines = [`# ${title}`, ''];
  for (const m of messages) {
    lines.push(`## ${m.role === 'user' ? 'You' : assistant} — ${m.createdAt}`, '', m.text || (m.error ? `_Error: ${m.error.message}_` : ''), '');
    if (m.tools?.length) {
      lines.push('<details><summary>Tool activity</summary>', '');
      for (const t of m.tools) lines.push(`- ${t.tool} (${t.status}): ${t.summary}`);
      lines.push('', '</details>', '');
    }
  }
  return lines.join('\n');
}

/**
 * Handlers for every IPC channel. Directories that grant FRIDAY new access must come
 * from a native dialog the user interacted with (tracked in `dialogApproved`), so a
 * compromised renderer cannot authorize arbitrary paths.
 */
export function createHandlers(app: FridayApp, shell: ShellDeps, chips?: ChipService): Handlers {
  const dialogApproved = new Set<string>();
  const approvedFiles = new Set<string>();

  const requireUserSelected = async (p: string, purpose: string): Promise<string> => {
    const abs = path.resolve(expandHome(p));
    const real = await fs.realpath(abs).catch(() => abs);
    if (dialogApproved.has(real) || dialogApproved.has(abs) || app.pathGuard.isAuthorized(real)) return real;
    throw new FridayError('permission', `${purpose} must be chosen with the folder picker.`);
  };

  /**
   * The folder picker. With `typed` (a pasted path) the folder must exist and the user confirms it
   * in a native dialog — "Browse…" there opens the normal picker at that folder.
   */
  const pickDirectory = async (title: string, typed?: string, defaultPath?: string): Promise<string | null> => {
    let dir: string | null;
    if (typed?.trim()) {
      const abs = path.resolve(expandHome(cleanTypedPath(typed)));
      const st = await fs.stat(abs).catch(() => null);
      if (!st) throw new FridayError('not_found', `There is no folder at ${abs}.`);
      if (!st.isDirectory()) throw new FridayError('validation', `${abs} is a file, not a folder.`);
      const answer = shell.confirmDirectory ? await shell.confirmDirectory(title, abs) : 'browse';
      if (answer === 'cancel') return null;
      dir = answer === 'use' ? abs : await shell.selectDirectory(title, abs);
    } else {
      dir = await shell.selectDirectory(title, defaultPath);
    }
    if (!dir) return null;
    const real = await fs.realpath(dir).catch(() => dir);
    dialogApproved.add(real);
    return real;
  };

  const requireChips = (): ChipService => {
    if (!chips) throw new FridayError('internal', 'Memory chips are not available in this context.');
    return chips;
  };
  const knownChip = async (p: string): Promise<string> => {
    const list = await requireChips().list();
    if (!list.some((c) => c.path === p)) throw new FridayError('permission', 'Unknown chip. Add it to the library first.');
    return p;
  };

  const exportFile = async (name: string, content: string): Promise<string> => {
    const file = path.join(app.paths.exports, name);
    await atomicWrite(file, content);
    return file;
  };

  return {
    'app:info': () => app.info(),
    'app:dashboard': () => app.dashboard(),
    'app:toolchains': () => app.toolchains.detect(true),
    'app:openPath': async ({ path: p }) => {
      const abs = path.resolve(expandHome(p));
      const isChip = chips ? (await chips.list()).some((c) => c.path === abs) : false;
      if (!isChip && !isInside(abs, app.paths.root) && !app.pathGuard.isAuthorized(abs)) throw new FridayError('permission', 'Only FRIDAY data and authorized directories can be opened.');
      await shell.openPath(abs);
    },
    'app:selectDirectory': ({ title, path: typed }) => pickDirectory(title ?? 'Choose a folder', typed),
    'app:selectFiles': async () => {
      const files = await shell.selectFiles();
      for (const f of files) approvedFiles.add(f);
      return files;
    },
    'app:copy': ({ text }) => {
      if (!shell.writeClipboard) throw new FridayError('internal', 'The clipboard is not available here.');
      shell.writeClipboard(text);
    },
    'app:openExternal': async ({ url }) => {
      if (!/^https?:\/\//i.test(url)) throw new FridayError('validation', 'Only http(s) links can be opened.');
      await shell.openExternal(url);
    },
    'app:diagnostics': async () => {
      const report = redact(await app.diagnostics());
      return exportFile(`diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`, report).then(() => report);
    },

    'usage:summary': () => app.usage.summary(),
    'system:vitals': () => app.vitals.sample(),
    'briefing:get': () => app.briefing(),
    'voice:speak': ({ text }) => ({ spoken: app.speak(text, true) }),
    'voice:stop': () => app.stopSpeaking(),
    'voice:voices': () => app.voice.voices(),
    'voice:status': async () => ({ hasKey: !!(await app.credentials.get('tts_api_key')), systemAvailable: app.voice.available }),
    'voice:setKey': async ({ key }) => {
      if (key.trim()) await app.credentials.set('tts_api_key', key.trim());
      else await app.credentials.delete('tts_api_key');
    },
    'routines:list': () => app.scheduler.list(),
    'routines:create': (input) => app.scheduler.create(input),
    'routines:setEnabled': ({ id: rid, enabled }) => app.scheduler.setEnabled(rid, enabled),
    'routines:delete': ({ id: rid }) => app.scheduler.delete(rid),
    'window:quickAsk': ({ show }) => shell.quickAsk?.(show),
    'window:showMain': ({ conversationId }) => shell.showMain?.(conversationId),
    'banner:click': ({ id: bid }) => shell.banner?.('click', bid),
    'banner:close': ({ id: bid }) => shell.banner?.('close', bid),
    'usage:conversation': ({ conversationId }) => app.usage.totalsSince(null, conversationId),

    'settings:get': () => app.settings.get(),
    'settings:update': async (patch) => {
      const current = app.settings.get();
      const dirs = (patch.workspace as { authorizedDirectories?: string[] } | undefined)?.authorizedDirectories;
      if (dirs) {
        const added = dirs.filter((d) => !current.workspace.authorizedDirectories.includes(d));
        for (const d of added) await requireUserSelected(d, 'Authorized directories');
      }
      const backupDir = (patch.backup as { autoBackupDir?: string } | undefined)?.autoBackupDir;
      if (backupDir && backupDir !== current.backup.autoBackupDir) {
        const real = await requireUserSelected(backupDir, 'The backup folder');
        const dataRoot = await fs.realpath(app.paths.root).catch(() => app.paths.root);
        if (isInside(real, dataRoot) || isInside(real, app.paths.root)) throw new FridayError('validation', 'Choose a backup folder outside FRIDAY’s data folder, so backups survive if the data folder is lost.');
      }
      const sync = patch.sync as { claudeCode?: { dir?: string }; claudeAi?: { watchDir?: string } } | undefined;
      if (sync?.claudeCode?.dir && sync.claudeCode.dir !== current.sync.claudeCode.dir) await requireUserSelected(sync.claudeCode.dir, 'The Claude Code folder');
      if (sync?.claudeAi?.watchDir && sync.claudeAi.watchDir !== current.sync.claudeAi.watchDir) await requireUserSelected(sync.claudeAi.watchDir, 'The watched folder');
      const ws = (patch.workspace as { defaultWorkspace?: string } | undefined)?.defaultWorkspace;
      if (ws && ws !== current.workspace.defaultWorkspace) await requireUserSelected(ws, 'The workspace directory');
      const next = await app.settings.update(patch);
      app.logger.info('system', 'settings.updated', `Settings updated: ${Object.keys(patch).join(', ')}`, patch);
      return next;
    },
    'data:inspectFolder': async ({ path: p }) => app.inspectDataFolder(await requireUserSelected(p, 'The data folder')),
    'data:relocate': async ({ path: p, mode }) => {
      const r = await app.relocateData(await requireUserSelected(p, 'The data folder'), mode);
      await shell.setDataDir(r.newDataDir);
      setTimeout(() => shell.relaunch(), 400);
      return r;
    },

    'provider:status': () => app.providerStatus(),
    'provider:refreshStatus': () => app.providerStatus(true),
    'provider:setApiKey': ({ apiKey }) => app.setApiKey(apiKey),
    'provider:removeApiKey': () => app.removeApiKey(),
    'provider:test': () => app.testProvider(),
    'provider:listModels': () => app.provider.listModels(),

    'chat:listConversations': (q) => app.conversations.list(q),
    'chat:getMessages': ({ conversationId }) => app.conversations.messages(conversationId),
    'chat:createConversation': ({ title, projectId }) => app.conversations.create(title?.trim() || 'New conversation', projectId ?? null),
    'chat:renameConversation': ({ id: cid, title }) => renameConversation(app, cid, title),
    'chat:suggestTitle': async ({ id: cid }) => ({ title: await suggestTitle(app, cid) }),
    'chat:models': () => app.chatModels(),
    'chat:setModel': async ({ id: cid, model }) => {
      app.conversations.get(cid);
      if (model === null) app.conversations.setModel(cid, null);
      else {
        const provider = app.settings.get().ai.provider;
        const ok = provider === 'claude-code' ? CLAUDE_CODE_CHOICES.some((c) => c.id === model) : CLAUDE_MODEL_ID.test(model);
        if (!ok) throw new FridayError('validation', `“${model}” isn’t a model ${provider === 'claude-code' ? 'Claude Code' : 'the API'} accepts.`);
        app.conversations.setModel(cid, encodeModelChoice(provider, model));
      }
      return app.conversations.get(cid);
    },
    'chat:setProject': ({ id: cid, projectId }) => {
      if (projectId) app.projects.get(projectId);
      app.conversations.setProject(cid, projectId);
      return app.conversations.get(cid);
    },
    'chat:deleteConversation': ({ id: cid }) => {
      if (app.engine.isRunning(cid)) throw new FridayError('conflict', 'Stop the running task before deleting this conversation.');
      const c = app.conversations.get(cid);
      app.conversations.delete(cid);
      app.logger.info('system', 'conversation.deleted', `Deleted conversation "${c.title}"`);
    },
    'chat:exportConversation': async ({ id: cid, format }) => {
      const c = app.conversations.get(cid);
      const msgs = app.conversations.messages(cid);
      const safe = c.title.replace(/[^\w.-]+/g, '-').slice(0, 60) || 'conversation';
      const content = format === 'json' ? JSON.stringify({ conversation: c, messages: msgs }, null, 2) : conversationMarkdown(c.title, msgs, app.chip.name);
      return { path: await exportFile(`conversations/${safe}-${cid.slice(-6)}.${format === 'json' ? 'json' : 'md'}`, redact(content)) };
    },
    'chat:send': async ({ conversationId, text: t, projectId, attachments, skillIds }) => {
      for (const a of attachments ?? []) if (!approvedFiles.has(a)) throw new FridayError('permission', 'Attachments must be chosen with the file picker.');
      const skills: Array<{ id: string; name: string }> = [];
      for (const sid of new Set(skillIds ?? [])) {
        const sk = await app.skills.get(sid);
        if (!sk.enabled) throw new FridayError('permission', `The skill “${sk.name}” is turned off or awaiting review in the Skills screen.`);
        skills.push({ id: sk.id, name: sk.name });
      }
      return { runId: app.engine.send({ conversationId, text: t, projectId, attachments, skills }).runId };
    },
    'chat:retry': ({ conversationId }) => ({ runId: app.engine.retry(conversationId).runId }),
    'chat:stop': ({ runId }) => app.engine.stop(runId),
    'chat:searchMessages': ({ query, limit }) => app.conversations.searchMessages(query, limit ?? 20),

    'approval:list': ({ status }) => app.tasks.approvals({ status }),
    'approval:resolve': ({ id: aid, approved, always }) => app.approvals.resolve(aid, approved, always),
    'permissions:rules': ({ remove }) => {
      if (remove) app.commandRules.remove(remove);
      return app.commandRules.list();
    },

    'tasks:list': (q) => app.tasks.list(q),
    'tasks:get': ({ id: tid }) => ({ task: app.tasks.get(tid), tools: app.tasks.tools(tid), fileChanges: app.tasks.fileChanges(tid), approvals: app.tasks.approvals({ taskId: tid }) }),
    'tasks:cancel': ({ id: tid }) => {
      app.engine.stopTask(tid);
    },

    'memory:list': (q) => app.memory.list(q),
    'memory:save': async ({ content, kind: k, projectId, replaces }) => app.memory.save(content, k, { projectId: projectId ?? null, replaces, origin: { type: 'user' } }),
    'memory:update': ({ id: mid, content, kind: k }) => app.memory.update(mid, content, k),
    'memory:delete': async ({ id: mid }) => {
      const entry = app.memory.get(mid);
      if (entry.status === 'pending_approval') await app.memory.rejectPending(mid);
      else await app.memory.delete(mid);
    },
    'memory:search': ({ query, limit }) => app.memory.search(query, limit ?? 20),
    'memory:listFiles': () => app.store.list(),
    'memory:readFile': async ({ path: p }) => ({ path: p, content: await app.store.read(p) }),
    'memory:writeFile': async ({ path: p, content }) => {
      if (redact(content) !== content) throw new FridayError('validation', 'This content looks like it contains a secret. Secrets must not be stored in memory files.');
      await app.store.write(p, content);
      await app.memory.sync();
      if (p.startsWith('skills/')) await app.skills.sync();
      app.logger.info('memory', 'file.edited', `Edited brain/${p} in the Memory screen`);
      const file = (await app.store.list()).find((f) => f.path === p);
      if (!file) throw new FridayError('not_found', 'File not found after write');
      return file;
    },
    'memory:consolidate': async () => {
      const conv = app.conversations.create('Memory consolidation');
      const prompt =
        'Run a memory consolidation pass. Use memory_search to review long-term memory for duplicates, contradictions and outdated entries. ' +
        'Propose specific merges or corrections; apply only clear duplicates/corrections with memory_save (using replaces). Summarize what you changed and list any unresolved conflicts for me to decide.';
      const { runId } = app.engine.send({ conversationId: conv.id, text: prompt });
      return { summary: `Consolidation started in conversation "${conv.title}" (run ${runId}).`, taskId: null };
    },
    'memory:approve': ({ id: mid }) => app.memory.approvePending(mid),
    'import:selectSource': async ({ source }) => {
      const p = (await shell.selectImportSource?.(source)) ?? null;
      if (p) dialogApproved.add(p);
      return p;
    },
    'import:preview': ({ source, path: p }) => {
      if (!dialogApproved.has(p)) throw new FridayError('permission', 'Choose the import source with the picker.');
      return app.imports.preview(source, p);
    },
    'import:run': ({ source, path: p, conversations, knowledge }) => {
      if (!dialogApproved.has(p)) throw new FridayError('permission', 'Choose the import source with the picker.');
      return app.imports.run(source, p, { conversations, knowledge });
    },
    'import:status': () => ({ pendingDistill: app.imports.pendingDistillCount(), running: app.imports.running, imported: app.conversations.imported(100_000).length }),
    'import:distill': ({ limit }) => {
      void app.imports.distill(limit).catch((err: Error) => app.logger.error('memory', 'import.distill_error', err.message));
      return { started: true };
    },
    'import:cancel': () => app.imports.cancelDistill(),
    'sync:status': () => app.sync.status(),
    'claude:activity': () => app.monitor.activity(),
    'challenges:list': (req) => app.challenges.list({ includeArchived: (req as { includeArchived?: boolean } | undefined)?.includeArchived }),
    'challenges:save': ({ id: cid, challenge }) => app.challenges.save(cid, challenge),
    'challenges:delete': ({ id: cid }) => app.challenges.delete(cid),
    'challenges:archive': ({ id: cid, archived }) => app.challenges.setArchived(cid, archived),
    'challenges:duplicate': ({ id: cid }) => app.challenges.duplicate(cid),
    'challenges:checkIn': ({ id: cid, day, status, value, note }) => app.challenges.checkIn(cid, day, { status, value, note }),
    'challenges:addValue': ({ id: cid, day, amount }) => app.challenges.addValue(cid, day, amount),
    'challenges:plan': ({ goal }) => app.challenges.plan(goal),
    'challenges:coach': ({ id: cid }) => {
      const c = cid ? app.challenges.get(cid) : null;
      const conv = app.conversations.create(`🔥 Coach: ${c ? c.title : 'my challenges'}`.slice(0, 120));
      const text =
        `Be my habit coach. Here is my challenge data (from FRIDAY's Challenges tracker):\n\n${app.challenges.coachBrief(cid)}\n\n` +
        'Reply briefly with: what’s going well, what’s slipping and a likely reason, 2–3 specific adjustments (target, schedule or reminder time — you can apply them with create_challenge only if I agree), and one line of encouragement.';
      app.engine.send({ conversationId: conv.id, text });
      return { conversationId: conv.id };
    },
    'shortcuts:list': () => app.shortcuts.list(),
    'shortcuts:save': ({ id: sid, shortcut }) => app.shortcuts.save(sid, shortcut),
    'shortcuts:delete': ({ id: sid }) => app.shortcuts.delete(sid),
    'shortcuts:trust': ({ id: sid }) => app.shortcuts.trust(sid),
    'shortcuts:pin': ({ id: sid, pinned }) => app.shortcuts.setPinned(sid, pinned),
    'shortcuts:move': ({ id: sid, folder: f }) => app.shortcuts.move(sid, f),
    'shortcuts:folders': () => app.shortcuts.folders(),
    'daily:get': (req) => ({ settings: app.daily.settings(), reports: app.daily.list((req as { limit?: number } | undefined)?.limit ?? 30) }),
    'daily:generate': ({ kind }) => app.daily.generate(kind),
    'daily:settings': (patch) => app.daily.updateSettings(patch),
    'daily:answer': ({ id: rid, text: t }) => app.daily.answer(rid, t),
    'engineering:list': () => app.engineering.list(),
    'connectors:list': async ({ refresh }) => {
      if (refresh || !app.connectors.status().length) await app.connectors.discover({ refreshClaudeAi: refresh });
      return app.connectors.status();
    },
    'connectors:setEnabled': ({ id: cid, enabled }) => app.connectors.setEnabled(cid, enabled),
    'workday:status': () => app.workday.status(),
    'workday:connectSlack': ({ token }) => app.workday.connectSlack(token),
    'workday:disconnectSlack': () => app.workday.disconnectSlack(),
    'workday:setGoogleClient': ({ clientId, clientSecret }) => app.workday.setGoogleClient(clientId, clientSecret),
    'workday:connectGoogle': () => app.workday.connectGoogle(),
    'workday:disconnectGoogle': () => app.workday.disconnectGoogle(),
    'workday:sync': async () => {
      await app.workday.sync();
      return app.workday.status();
    },
    'workday:briefing': ({ withSummary }) => app.workday.briefing({ withSummary }),
    'workday:endOfDay': ({ withSummary }) => app.workday.endOfDay({ withSummary }),
    'workday:tasks': (f) => app.workday.listTasks(f),
    'workday:updateTask': ({ id: tid, ...patch }) => app.workday.updateTask(tid, patch),
    'workday:meetings': ({ since, until }) => app.workday.listMeetings(since, until),
    'workday:messages': (f) => app.workday.listMessages(f),
    'workday:items': ({ kinds, since }) => app.workday.listItems(kinds, since),
    'workday:search': ({ question, withAnswer }) => app.workday.search(question, { withAnswer }),
    'workday:draftReply': ({ id: tid }) => app.workday.draftReply(tid),
    'workday:toChat': ({ id: tid }) => {
      const task = app.workday.getTask(tid);
      const conv = app.conversations.create(`Work: ${task.title}`.slice(0, 120), null);
      const { runId } = app.engine.send({ conversationId: conv.id, text: app.workday.chatPrompt(tid) });
      return { conversationId: conv.id, runId };
    },
    'workday:deleteData': async () => {
      await app.workday.deleteAllData();
      return app.workday.status();
    },
    'workday:slackManifest': () => SLACK_APP_MANIFEST,
    'knowledge:stats': () => app.knowledge.stats(),
    'knowledge:query': (q) => app.knowledge.query(q),
    'knowledge:list': ({ includeArchived, ...f }) => app.knowledge.list({ ...f, includeGlobal: true, statuses: includeArchived ? ['active', 'archived'] : ['active'] }),
    'knowledge:entity': ({ id: eid, limit }) => ({ entity: app.knowledge.get(eid), graph: app.knowledge.neighbors(eid, limit ?? 60), versions: app.knowledge.versions(eid) }),
    'knowledge:timeline': (f) => app.knowledge.timeline({ ...f, includeGlobal: true }),
    'knowledge:update': ({ id: eid, ...patch }) => app.knowledge.update(eid, patch),
    'knowledge:delete': ({ id: eid }) => app.knowledge.delete(eid),
    'knowledge:restore': ({ versionId }) => app.knowledge.restore(versionId),
    'knowledge:dismiss': ({ id: eid, flag }) => app.knowledge.dismissFlag(eid, flag),
    'knowledge:promote': ({ id: eid }) => app.knowledge.promote(eid),
    'knowledge:rebuild': () => app.knowledge.index(),
    'knowledge:consolidate': () => app.knowledge.consolidate(),
    'knowledge:extract': (src) => app.knowledge.extract(src, { force: src.force }),
    'engineering:get': ({ id: sid }) => app.engineering.detail(sid),
    'engineering:rollback': ({ id: sid }) => app.engineering.rollback(sid),
    'engineering:resume': ({ id: sid }) => {
      const s = app.engineering.get(sid);
      if (s.status === 'active') throw new FridayError('conflict', 'This session is still running.');
      const conversationId =
        s.conversationId && app.conversations.find(s.conversationId) ? s.conversationId : app.conversations.create(`Resume: ${s.title}`.slice(0, 120), s.projectId).id;
      const { runId } = app.engine.send({ conversationId, text: `/friday-mode ${app.engineering.resumeBrief(sid)}`, engineeringSessionId: sid });
      return { conversationId, runId };
    },
    'engineering:stop': ({ id: sid }) => void app.engine.stopTask(app.engineering.get(sid).taskId),
    'shortcuts:automations': (req) => {
      const paused = (req as { paused?: boolean } | undefined)?.paused;
      if (typeof paused === 'boolean') app.triggers.setPaused(paused);
      return { paused: app.triggers.paused };
    },
    'shortcuts:createFolder': ({ folder: f }) => app.shortcuts.createFolder(f),
    'shortcuts:renameFolder': ({ from, to }) => app.shortcuts.renameFolder(from, to),
    'shortcuts:deleteFolder': ({ folder: f }) => app.shortcuts.deleteFolder(f),
    'shortcuts:run': ({ id: sid, inputs }) => app.shortcuts.start(sid, inputs ?? {}),
    'shortcuts:cancel': ({ runId }) => app.shortcuts.cancel(runId),
    'shortcuts:runs': ({ shortcutId }) => app.shortcuts.runs(shortcutId),
    'shortcuts:branches': ({ folder: f }) => app.shortcuts.branches(f),
    // A folder picked here becomes one FRIDAY may work in (the user chose it in a native dialog).
    'shortcuts:pickFolder': async (req) => {
      const { defaultPath: suggested, path: typed } = (req ?? {}) as { defaultPath?: string; path?: string };
      const start = suggested ? path.resolve(expandHome(suggested)) : undefined;
      const real = await pickDirectory('Choose the folder for this shortcut — use New Folder to create one', typed, start && (await fs.stat(start).catch(() => null)) ? start : undefined);
      if (!real) return null;
      const current = app.settings.get().workspace.authorizedDirectories;
      if (!app.pathGuard.isAuthorized(real) && !current.includes(real)) await app.settings.update({ workspace: { authorizedDirectories: [...current, real] } });
      return real;
    },
    'shortcuts:reveal': async ({ path: p }) => {
      const abs = path.resolve(expandHome(p));
      if (!(await fs.stat(abs).catch(() => null))) throw new FridayError('not_found', 'That file no longer exists.');
      shell.showItemInFolder?.(abs);
    },
    'shortcuts:draft': ({ description }) => app.shortcuts.draft(description),
    'claude:checkLimits': () => app.monitor.checkLimits(),
    'sync:run': async ({ source }) => {
      await app.sync.runNow(source);
      return app.sync.status();
    },
    'memory:reindex': async () => {
      const r = await app.memory.sync();
      await app.skills.sync();
      return { indexed: r.entries + r.chunks };
    },

    'backup:create': async ({ scope }) => {
      const r = await app.backups.create(scope);
      app.logger.info('backup', 'backup.created', `Created ${scope} backup (${Math.round(r.bytes / 1024)} KB)`, { path: r.path });
      return r;
    },
    'backup:validate': async ({ path: p }) => {
      if (!dialogApproved.has(p) && !isInside(path.resolve(p), app.paths.root)) throw new FridayError('permission', 'Choose the archive with the file picker.');
      return app.backups.validate(p);
    },
    'backup:restore': async ({ path: p }) => {
      if (!dialogApproved.has(p) && !isInside(path.resolve(p), app.paths.root)) throw new FridayError('permission', 'Choose the archive with the file picker.');
      return app.restoreBackup(p);
    },
    'backup:autoStatus': () => app.autoBackupStatus(),
    'backup:runAuto': () => app.runAutoBackup(true),
    'backup:selectArchive': async () => {
      const f = await shell.selectArchive();
      if (f) dialogApproved.add(f);
      return f;
    },

    'projects:list': () => app.projects.list(),
    'projects:get': ({ id: pid }) => app.projects.detail(pid),
    'projects:add': async ({ path: p, name }) => app.projects.addExisting(await requireUserSelected(p, 'Project directories'), name),
    'projects:update': ({ id: pid, patch }) => app.projects.update(pid, patch),
    'projects:remove': ({ id: pid }) => app.projects.remove(pid),
    'projects:reindex': ({ id: pid }) => app.projects.reindex(pid),

    'skills:list': ({ search }) => app.skills.list(search),
    'skills:get': ({ id: sid }) => app.skills.get(sid),
    'skills:save': ({ id: sid, body }) => app.skills.save(sid, body),
    'skills:setEnabled': ({ id: sid, enabled }) => app.skills.setEnabled(sid, enabled),

    'activity:list': (q) => app.activity.list(q),
    'activity:export': async (q) => {
      const rows = app.activity.list({ ...q, limit: q.limit ?? 5000 });
      return { path: await exportFile(`activity-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`, rows.map((r) => JSON.stringify(r)).join('\n') + '\n') };
    },

    // Chip paths must be library entries or folders the user picked in a native dialog.
    'chips:list': () => requireChips().list(),
    'chips:create': async ({ location, ...rest }) => requireChips().create({ ...rest, location: location ? await requireUserSelected(location, 'The chip location') : undefined }),
    'chips:load': async ({ path: p }) => requireChips().load(await knownChip(p)),
    'chips:duplicate': async ({ path: p, name }) => requireChips().duplicate(await knownChip(p), name),
    'chips:rename': ({ name, description }) => requireChips().renameActive(name, description),
    'chips:addExisting': async ({ path: p }) => requireChips().addExisting(await requireUserSelected(p, 'The chip folder')),
    'chips:import': async ({ archive, name }) => {
      if (!dialogApproved.has(archive)) throw new FridayError('permission', 'Choose the archive with the file picker.');
      return requireChips().importArchive(archive, name);
    },
    'chips:remove': async ({ path: p }) => requireChips().remove(await knownChip(p)),

  };
}

/** A path as people paste it: quoted, with a file:// prefix, or with shell-escaped spaces. */
export function cleanTypedPath(raw: string): string {
  let p = raw.trim().replace(/^(['"])(.*)\1$/, '$2');
  if (p.startsWith('file://')) p = decodeURIComponent(p.slice('file://'.length));
  return p.replace(/\\ /g, ' ').replace(/\/+$/, '') || '/';
}
