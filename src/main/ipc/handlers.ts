import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { IpcChannel, IpcRequest, IpcResponse } from '@shared/ipc';
import type { Message } from '@shared/types';
import { FridayError } from '../core/errors';
import { expandHome } from '../core/paths';
import { atomicWrite } from '../core/util';
import { redact } from '../core/redact';
import type { FridayApp } from '../services/app';
import { isInside } from '../security/pathGuard';
import type { ChipService } from '../chips/chipService';

/** Native capabilities supplied by the Electron shell (stubbed in tests). */
export interface ShellDeps {
  selectDirectory(title?: string): Promise<string | null>;
  selectFiles(): Promise<string[]>;
  selectArchive(): Promise<string | null>;
  openPath(p: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  setDataDir(p: string): Promise<void>;
  /** Restart FRIDAY (used after changing the data folder). */
  relaunch(): void;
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
  'app:selectDirectory': z.object({ title: text(200).optional() }).strict(),
  'app:selectFiles': none,
  'app:openExternal': z.object({ url: z.string().url().max(4096) }).strict(),
  'app:diagnostics': none,
  'usage:summary': none,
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
  'chat:renameConversation': z.object({ id, title: z.string().min(1).max(200) }).strict(),
  'chat:setProject': z.object({ id, projectId: id.nullable() }).strict(),
  'chat:deleteConversation': z.object({ id }).strict(),
  'chat:exportConversation': z.object({ id, format: z.enum(['markdown', 'json']) }).strict(),
  'chat:send': z.object({ conversationId: id, text: z.string().min(1).max(200_000), projectId: id.nullable().optional(), attachments: z.array(anyPath).max(10).optional() }).strict(),
  'chat:retry': z.object({ conversationId: id }).strict(),
  'chat:stop': z.object({ runId: id.optional() }).strict(),
  'chat:searchMessages': z.object({ query: z.string().min(1).max(500), limit: z.number().int().min(1).max(100).optional() }).strict(),
  'approval:list': z.object({ status: z.literal('pending').optional() }).strict(),
  'approval:resolve': z.object({ id, approved: z.boolean() }).strict(),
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
  'parity:run': z.object({ androidPath: anyPath, iosPath: anyPath }).strict(),
  'parity:export': z.object({ reportId: id, format: z.enum(['markdown', 'json', 'csv']) }).strict(),
  'parity:list': none,
  'parity:get': z.object({ id }).strict(),
};

type Handlers = { [C in IpcChannel]: (req: IpcRequest<C>) => Promise<IpcResponse<C>> | IpcResponse<C> };

function conversationMarkdown(title: string, messages: Message[]): string {
  const lines = [`# ${title}`, ''];
  for (const m of messages) {
    lines.push(`## ${m.role === 'user' ? 'You' : 'FRIDAY'} — ${m.createdAt}`, '', m.text || (m.error ? `_Error: ${m.error.message}_` : ''), '');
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
    'app:selectDirectory': async ({ title }) => {
      const dir = await shell.selectDirectory(title);
      if (dir) dialogApproved.add(await fs.realpath(dir).catch(() => dir));
      return dir;
    },
    'app:selectFiles': async () => {
      const files = await shell.selectFiles();
      for (const f of files) approvedFiles.add(f);
      return files;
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
    'chat:renameConversation': ({ id: cid, title }) => app.conversations.rename(cid, title),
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
      const content = format === 'json' ? JSON.stringify({ conversation: c, messages: msgs }, null, 2) : conversationMarkdown(c.title, msgs);
      return { path: await exportFile(`conversations/${safe}-${cid.slice(-6)}.${format === 'json' ? 'json' : 'md'}`, redact(content)) };
    },
    'chat:send': ({ conversationId, text: t, projectId, attachments }) => {
      for (const a of attachments ?? []) if (!approvedFiles.has(a)) throw new FridayError('permission', 'Attachments must be chosen with the file picker.');
      return { runId: app.engine.send({ conversationId, text: t, projectId, attachments }).runId };
    },
    'chat:retry': ({ conversationId }) => ({ runId: app.engine.retry(conversationId).runId }),
    'chat:stop': ({ runId }) => app.engine.stop(runId),
    'chat:searchMessages': ({ query, limit }) => app.conversations.searchMessages(query, limit ?? 20),

    'approval:list': ({ status }) => app.tasks.approvals({ status }),
    'approval:resolve': ({ id: aid, approved }) => app.approvals.resolve(aid, approved),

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

    'parity:run': async ({ androidPath, iosPath }) => {
      const a = await requireUserSelected(androidPath, 'The Android SDK directory');
      const i = await requireUserSelected(iosPath, 'The iOS SDK directory');
      return app.parity.analyze(a, i);
    },
    'parity:export': async ({ reportId, format }) => ({ path: await app.parity.export(reportId, format) }),
    'parity:list': () => app.parity.list(),
    'parity:get': ({ id: rid }) => app.parity.get(rid),
  };
}
