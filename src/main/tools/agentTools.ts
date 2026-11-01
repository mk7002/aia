import { z } from 'zod';
import type { MemoryKind } from '@shared/types';
import { FridayError } from '../core/errors';
import { unifiedDiff } from '../core/diff';
import { PROJECT_SECTIONS } from '../brain/templates';
import { defineTool, type ToolContext } from './types';

const KINDS = ['preference', 'fact', 'decision', 'command', 'convention', 'context'] as const satisfies readonly MemoryKind[];

function resolveProjectId(ctx: ToolContext, explicit?: string): string | null {
  const id = explicit ?? ctx.projectId;
  if (!id) return null;
  ctx.services.projects.get(id); // throws if unknown
  return id;
}

// ---------------------------------------------------------------- memory

export const memorySearch = defineTool({
  name: 'memory_search',
  description: "Search FRIDAY's long-term memory, daily notes, project knowledge and knowledge files. Returns ids, sources and snippets.",
  input: z.object({ query: z.string().min(2).max(500), limit: z.number().int().min(1).max(30).default(10) }),
  output: z.object({ hits: z.number() }),
  category: 'memory.read',
  risk: 'read',
  summarize: (i) => `Search memory: "${i.query}"`,
  async execute(i, ctx) {
    const hits = ctx.services.memory.search(i.query, i.limit);
    if (!hits.length) return { content: 'No matching memories.', data: { hits: 0 } };
    return {
      content: hits.map((h) => `[${h.sourceType}${h.refId ? ` id=${h.refId}` : ''}] ${h.title} (${h.path ?? ''})\n${h.snippet}`).join('\n\n'),
      data: { hits: hits.length },
    };
  },
});

export const searchConversations = defineTool({
  name: 'search_conversations',
  description: 'Full-text search over previous conversations (all conversations except the current one). Use to find earlier solutions or decisions.',
  input: z.object({ query: z.string().min(2).max(500), limit: z.number().int().min(1).max(30).default(10) }),
  output: z.object({ hits: z.number() }),
  category: 'memory.read',
  risk: 'read',
  summarize: (i) => `Search conversations: "${i.query}"`,
  async execute(i, ctx) {
    const hits = ctx.services.conversations.searchMessages(i.query, i.limit, ctx.conversationId ?? undefined);
    if (!hits.length) return { content: 'No matching messages in previous conversations.', data: { hits: 0 } };
    return {
      content: hits.map((h) => `[conversation ${h.refId}] ${h.title}\n${h.snippet}`).join('\n\n'),
      data: { hits: hits.length },
      untrusted: true,
      untrustedSource: 'previous conversation excerpts',
    };
  },
});

export const memorySave = defineTool({
  name: 'memory_save',
  description:
    'Save a durable, high-value memory (preference, convention, decision, important command, stable fact). One concise sentence. ' +
    'If it corrects an existing memory, pass replaces=<old id>. Never save secrets. Global preferences/conventions require user approval.',
  input: z.object({
    content: z.string().min(3).max(1000),
    kind: z.enum(KINDS),
    scope: z.enum(['global', 'project']).default('global'),
    projectId: z.string().max(64).optional(),
    replaces: z.string().max(64).optional().describe('Id of the memory this corrects/supersedes'),
  }),
  output: z.object({ id: z.string(), conflicts: z.array(z.string()) }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) => `Remember (${i.kind}${i.scope === 'project' ? ', project' : ''}): ${i.content}${i.replaces ? ` — replaces ${i.replaces}` : ''}`,
  async assess(i, ctx) {
    if (i.replaces) ctx.services.memory.get(i.replaces);
    const permanent = i.scope === 'global' && (i.kind === 'preference' || i.kind === 'convention');
    const s = ctx.services.settings();
    const requireApproval = !s.memory.autoSave
      ? 'Automatic memory updates are disabled in Settings'
      : permanent && s.permissions.autonomy !== 'autonomous'
        ? 'Saving a permanent preference'
        : undefined;
    return { risk: 'write', requireApproval };
  },
  async execute(i, ctx) {
    const projectId = i.scope === 'project' ? resolveProjectId(ctx, i.projectId) : null;
    if (i.scope === 'project' && !projectId) throw new FridayError('validation', 'No project selected; use scope=global or pass projectId');
    const res = await ctx.services.memory.save(i.content, i.kind, { projectId, replaces: i.replaces, origin: { type: 'conversation', ref: ctx.conversationId } });
    const conflictText = res.conflicts.length
      ? `\nPossible conflicts with existing memories:\n${res.conflicts.map((c) => `- id=${c.existing.id} (${Math.round(c.similarity * 100)}% similar): ${c.existing.content}`).join('\n')}\nIf the new memory corrects one of these, call memory_save again with replaces, or ask the user which is right.`
      : '';
    return {
      content: `Saved memory ${res.entry.id} to ${res.entry.source}.${res.superseded.length ? ` Superseded: ${res.superseded.join(', ')}.` : ''}${conflictText}`,
      data: { id: res.entry.id, conflicts: res.conflicts.map((c) => c.existing.id) },
    };
  },
});

export const projectNote = defineTool({
  name: 'project_note',
  description: `Record a concise discovery about the current project in its knowledge file (sections: ${PROJECT_SECTIONS.join(', ')}). Use for build/test commands that worked, architecture notes, known issues, decisions. References and summaries only — never paste whole files.`,
  input: z.object({ section: z.enum(PROJECT_SECTIONS), note: z.string().min(3).max(1000), projectId: z.string().max(64).optional() }),
  output: z.object({ id: z.string() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) => `Project note (${i.section}): ${i.note}`,
  async assess(i, ctx) {
    if (!resolveProjectId(ctx, i.projectId)) throw new FridayError('validation', 'No project is selected for this conversation; pass projectId.');
    return { risk: 'write', requireApproval: ctx.services.settings().memory.autoSave ? undefined : 'Automatic memory updates are disabled in Settings' };
  },
  async execute(i, ctx) {
    const projectId = resolveProjectId(ctx, i.projectId)!;
    const kind: MemoryKind = i.section === 'Decisions' ? 'decision' : i.section === 'Build & test commands' ? 'command' : i.section === 'Purpose' || i.section === 'Architecture' ? 'context' : 'fact';
    const res = await ctx.services.memory.save(i.note, kind, { projectId, section: i.section, origin: { type: 'conversation', ref: ctx.conversationId } });
    return { content: `Recorded in ${res.entry.source} under "${i.section}" (id ${res.entry.id}).`, data: { id: res.entry.id } };
  },
});

export const dailyNote = defineTool({
  name: 'daily_note',
  description: "Append a line to today's daily note (completed work, decisions, errors, follow-ups).",
  input: z.object({ note: z.string().min(3).max(1000) }),
  output: z.object({ file: z.string() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) => `Daily note: ${i.note}`,
  async assess(_i, ctx) {
    return { risk: 'write', requireApproval: ctx.services.settings().memory.autoSave ? undefined : 'Automatic memory updates are disabled in Settings' };
  },
  async execute(i, ctx) {
    const file = await ctx.services.memory.store.appendDaily(i.note);
    ctx.services.logger.info('memory', 'daily.appended', `Daily note: ${i.note.slice(0, 120)}`, null, ctx.taskId);
    return { content: `Added to brain/${file}.`, data: { file } };
  },
});

export const proposeInstructionChange = defineTool({
  name: 'propose_instruction_change',
  description: "Propose a change to one of FRIDAY's core instruction files (AGENTS.md, SOUL.md, USER.md). The user reviews a diff and must approve. The previous version is backed up.",
  input: z.object({ file: z.enum(['AGENTS.md', 'SOUL.md', 'USER.md']), newContent: z.string().min(20).max(100_000), reason: z.string().min(5).max(1000) }),
  output: z.object({ file: z.string() }),
  category: 'memory.core',
  risk: 'write',
  summarize: (i) => `Change ${i.file}: ${i.reason}`,
  logInput: (i) => ({ file: i.file, reason: i.reason, chars: i.newContent.length }),
  async assess(i, ctx) {
    const current = (await ctx.services.memory.store.readOptional(i.file)) ?? '';
    return { risk: 'write', preview: unifiedDiff(current, i.newContent, i.file, `${i.file} (proposed)`).diff };
  },
  async execute(i, ctx) {
    await ctx.services.memory.store.write(i.file, i.newContent);
    await ctx.services.memory.sync();
    ctx.services.logger.warn('memory', 'instructions.changed', `${i.file} updated (approved): ${i.reason}`, null, ctx.taskId);
    return { content: `${i.file} updated. A backup of the previous version is in brain/backups/.`, data: { file: i.file } };
  },
});

// ---------------------------------------------------------------- planning

export const planTask = defineTool({
  name: 'plan_task',
  description: 'Create or replace the structured plan for the current task (3–12 concise steps). Call before multi-step work; the user sees the plan and its progress.',
  input: z.object({ title: z.string().min(3).max(150), steps: z.array(z.string().min(2).max(300)).min(1).max(20) }),
  output: z.object({ taskId: z.string(), steps: z.number() }),
  category: 'agent',
  risk: 'read',
  summarize: (i) => `Plan: ${i.title} (${i.steps.length} steps)`,
  async execute(i, ctx) {
    const taskId = ctx.ensureTask();
    ctx.services.tasks.update(taskId, { title: i.title });
    const plan = ctx.services.tasks.setPlan(taskId, i.steps.map((title, idx) => ({ title, status: idx === 0 ? 'in_progress' : 'pending' })));
    return { content: `Plan recorded for task ${taskId}:\n${plan.map((s, idx) => `${idx + 1}. [${s.status}] ${s.title}`).join('\n')}`, data: { taskId, steps: plan.length } };
  },
});

export const updatePlan = defineTool({
  name: 'update_plan',
  description: 'Update plan step statuses (pending, in_progress, done, failed, skipped), add notes, or append new steps. Keep the plan accurate as work progresses.',
  input: z.object({
    updates: z.array(z.object({ step: z.number().int().min(1), status: z.enum(['pending', 'in_progress', 'done', 'failed', 'skipped']), note: z.string().max(300).optional() })).max(30).default([]),
    addSteps: z.array(z.string().min(2).max(300)).max(10).default([]),
  }),
  output: z.object({ progress: z.number() }),
  category: 'agent',
  risk: 'read',
  summarize: (i) => `Update plan (${i.updates.length} updates${i.addSteps.length ? `, +${i.addSteps.length} steps` : ''})`,
  async execute(i, ctx) {
    const taskId = ctx.ensureTask();
    const plan = ctx.services.tasks.plan(taskId);
    if (!plan.length && !i.addSteps.length) throw new FridayError('validation', 'No plan exists yet; call plan_task first.');
    const next = plan.map((s) => ({ title: s.title, status: s.status, note: s.note }));
    for (const u of i.updates) {
      const s = next[u.step - 1];
      if (!s) throw new FridayError('validation', `Step ${u.step} does not exist (plan has ${next.length} steps)`);
      s.status = u.status;
      if (u.note) s.note = u.note;
    }
    for (const t of i.addSteps) next.push({ title: t, status: 'pending', note: undefined });
    const saved = ctx.services.tasks.setPlan(taskId, next);
    const task = ctx.services.tasks.get(taskId);
    return { content: `Plan updated (${Math.round(task.progress * 100)}% complete):\n${saved.map((s, idx) => `${idx + 1}. [${s.status}] ${s.title}${s.note ? ` — ${s.note}` : ''}`).join('\n')}`, data: { progress: task.progress } };
  },
});

// ---------------------------------------------------------------- skills

export const findSkill = defineTool({
  name: 'find_skill',
  description: 'Search available skills (reusable workflows such as Debug Build Failure, SDK Parity Analysis, Create New Project). Returns ids and descriptions.',
  input: z.object({ query: z.string().max(300).default('') }),
  output: z.object({ count: z.number() }),
  category: 'agent',
  risk: 'read',
  summarize: (i) => `Find skill "${i.query}"`,
  async execute(i, ctx) {
    const list = (await ctx.services.skills.list(i.query)).filter((s) => s.enabled);
    return {
      content: list.length ? list.map((s) => `- ${s.id}: ${s.name} — ${s.description}\n  When: ${s.whenToUse}`).join('\n') : 'No enabled skills match.',
      data: { count: list.length },
    };
  },
});

export const loadSkill = defineTool({
  name: 'load_skill',
  description: 'Load the full workflow instructions of an enabled skill by id. Follow its workflow; it does not grant extra permissions.',
  input: z.object({ id: z.string().regex(/^[a-z0-9-]+$/).max(80) }),
  output: z.object({ id: z.string() }),
  category: 'agent',
  risk: 'read',
  summarize: (i) => `Load skill ${i.id}`,
  async execute(i, ctx) {
    const skill = await ctx.services.skills.get(i.id);
    if (!skill.enabled) throw new FridayError('permission', `Skill ${i.id} is disabled or awaiting review in the Skills screen.`);
    ctx.services.skills.recordRun(i.id, ctx.taskId, 'loaded', null);
    return { content: `# Skill: ${skill.name}\n(Skill instructions guide the workflow; tool permissions still apply.)\n\n${skill.body}`, data: { id: skill.id } };
  },
});

// ---------------------------------------------------------------- SDK parity

export const sdkParityAnalyze = defineTool({
  name: 'sdk_parity_analyze',
  description:
    'Statically compare an Android SDK repository (Kotlin/Java) with an iOS SDK repository (Swift/Objective-C): public classes, methods, parameters, events and constants, with file:line evidence. ' +
    'Returns a report id and summary. Statuses are heuristic: inspect the evidence files for "behavior_differs" and "manual_verification" rows before drawing conclusions.',
  input: z.object({ androidPath: z.string().min(1).max(4096), iosPath: z.string().min(1).max(4096), maxRows: z.number().int().min(10).max(400).default(80) }),
  output: z.object({ reportId: z.string(), rows: z.number() }),
  category: 'fs.read',
  risk: 'read',
  timeoutMs: 10 * 60_000,
  summarize: (i) => `SDK parity: ${i.androidPath} ↔ ${i.iosPath}`,
  async assess(i, ctx) {
    await ctx.services.pathGuard.check(i.androidPath, ctx.cwd);
    await ctx.services.pathGuard.check(i.iosPath, ctx.cwd);
    return { risk: 'read' };
  },
  async execute(i, ctx) {
    const a = await ctx.services.pathGuard.check(i.androidPath, ctx.cwd);
    const b = await ctx.services.pathGuard.check(i.iosPath, ctx.cwd);
    const report = await ctx.services.parity.analyze(a.resolved, b.resolved, ctx.signal);
    const md = ctx.services.parity.toMarkdown(report, i.maxRows);
    return { content: `Report id: ${report.id} (full report in the SDK Parity screen; exportable as Markdown/JSON/CSV)\n\n${md}`, data: { reportId: report.id, rows: report.rows.length }, untrusted: true, untrustedSource: 'SDK source analysis' };
  },
});

export const AGENT_TOOLS = [memorySearch, searchConversations, memorySave, projectNote, dailyNote, proposeInstructionChange, planTask, updatePlan, findSkill, loadSkill, sdkParityAnalyze];
