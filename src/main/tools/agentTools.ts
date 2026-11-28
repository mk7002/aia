import { isEngineeringSkill, PRINCIPLES_SKILL_ID } from '../skills/engineeringSkills';
import { personalizeEngineering, skillIdForCommand } from '@shared/engineering';
import { z } from 'zod';
import type { MemoryKind } from '@shared/types';
import { FridayError } from '../core/errors';
import { unifiedDiff } from '../core/diff';
import { PROJECT_SECTIONS } from '../brain/templates';
import { CHALLENGE_COLORS, dateKey as dateKeyOf } from '@shared/challenges';
import { isInFolder, normalizeCategory } from '@shared/shortcuts';
import { describe as describeChallenge } from '../challenges/challengeService';
import { defineTool, type ToolContext } from './types';

const KINDS = [
  'preference',
  'fact',
  'decision',
  'command',
  'convention',
  'context',
] as const satisfies readonly MemoryKind[];

function resolveProjectId(ctx: ToolContext, explicit?: string): string | null {
  const id = explicit ?? ctx.projectId;
  if (!id) return null;
  ctx.services.projects.get(id); // throws if unknown
  return id;
}

// ---------------------------------------------------------------- memory

export const memorySearch = defineTool({
  name: 'memory_search',
  description:
    "Search FRIDAY's long-term memory, daily notes, project knowledge and knowledge files. Returns ids, sources and snippets.",
  input: z.object({ query: z.string().min(2).max(500), limit: z.number().int().min(1).max(30).default(10) }),
  output: z.object({ hits: z.number() }),
  category: 'memory.read',
  risk: 'read',
  summarize: (i) => `Search memory: "${i.query}"`,
  async execute(i, ctx) {
    const hits = ctx.services.memory.search(i.query, i.limit);
    if (!hits.length) return { content: 'No matching memories.', data: { hits: 0 } };
    return {
      content: hits
        .map(
          (h) =>
            `[${h.sourceType}${h.refId ? ` id=${h.refId}` : ''}] ${h.title} (${h.path ?? ''})\n${h.snippet}`,
        )
        .join('\n\n'),
      data: { hits: hits.length },
    };
  },
});

export const searchConversations = defineTool({
  name: 'search_conversations',
  description:
    'Full-text search over previous conversations (all conversations except the current one). Use to find earlier solutions or decisions.',
  input: z.object({ query: z.string().min(2).max(500), limit: z.number().int().min(1).max(30).default(10) }),
  output: z.object({ hits: z.number() }),
  category: 'memory.read',
  risk: 'read',
  summarize: (i) => `Search conversations: "${i.query}"`,
  async execute(i, ctx) {
    const hits = ctx.services.conversations.searchMessages(i.query, i.limit, ctx.conversationId ?? undefined);
    if (!hits.length)
      return { content: 'No matching messages in previous conversations.', data: { hits: 0 } };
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
  summarize: (i) =>
    `Remember (${i.kind}${i.scope === 'project' ? ', project' : ''}): ${i.content}${i.replaces ? ` — replaces ${i.replaces}` : ''}`,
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
    if (i.scope === 'project' && !projectId)
      throw new FridayError('validation', 'No project selected; use scope=global or pass projectId');
    const res = await ctx.services.memory.save(i.content, i.kind, {
      projectId,
      replaces: i.replaces,
      origin: { type: 'conversation', ref: ctx.conversationId },
    });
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
  input: z.object({
    section: z.enum(PROJECT_SECTIONS),
    note: z.string().min(3).max(1000),
    projectId: z.string().max(64).optional(),
  }),
  output: z.object({ id: z.string() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) => `Project note (${i.section}): ${i.note}`,
  async assess(i, ctx) {
    if (!resolveProjectId(ctx, i.projectId))
      throw new FridayError('validation', 'No project is selected for this conversation; pass projectId.');
    return {
      risk: 'write',
      requireApproval: ctx.services.settings().memory.autoSave
        ? undefined
        : 'Automatic memory updates are disabled in Settings',
    };
  },
  async execute(i, ctx) {
    const projectId = resolveProjectId(ctx, i.projectId)!;
    const kind: MemoryKind =
      i.section === 'Decisions'
        ? 'decision'
        : i.section === 'Build & test commands'
          ? 'command'
          : i.section === 'Purpose' || i.section === 'Architecture'
            ? 'context'
            : 'fact';
    const res = await ctx.services.memory.save(i.note, kind, {
      projectId,
      section: i.section,
      origin: { type: 'conversation', ref: ctx.conversationId },
    });
    return {
      content: `Recorded in ${res.entry.source} under "${i.section}" (id ${res.entry.id}).`,
      data: { id: res.entry.id },
    };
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
    return {
      risk: 'write',
      requireApproval: ctx.services.settings().memory.autoSave
        ? undefined
        : 'Automatic memory updates are disabled in Settings',
    };
  },
  async execute(i, ctx) {
    const file = await ctx.services.memory.store.appendDaily(i.note);
    ctx.services.logger.info(
      'memory',
      'daily.appended',
      `Daily note: ${i.note.slice(0, 120)}`,
      null,
      ctx.taskId,
    );
    return { content: `Added to brain/${file}.`, data: { file } };
  },
});

export const proposeInstructionChange = defineTool({
  name: 'propose_instruction_change',
  description:
    "Propose a change to one of FRIDAY's core instruction files (AGENTS.md, SOUL.md, USER.md). The user reviews a diff and must approve. The previous version is backed up.",
  input: z.object({
    file: z.enum(['AGENTS.md', 'SOUL.md', 'USER.md']),
    newContent: z.string().min(20).max(100_000),
    reason: z.string().min(5).max(1000),
  }),
  output: z.object({ file: z.string() }),
  category: 'memory.core',
  risk: 'write',
  summarize: (i) => `Change ${i.file}: ${i.reason}`,
  logInput: (i) => ({ file: i.file, reason: i.reason, chars: i.newContent.length }),
  async assess(i, ctx) {
    const current = (await ctx.services.memory.store.readOptional(i.file)) ?? '';
    return {
      risk: 'write',
      preview: unifiedDiff(current, i.newContent, i.file, `${i.file} (proposed)`).diff,
    };
  },
  async execute(i, ctx) {
    await ctx.services.memory.store.write(i.file, i.newContent);
    await ctx.services.memory.sync();
    ctx.services.logger.warn(
      'memory',
      'instructions.changed',
      `${i.file} updated (approved): ${i.reason}`,
      null,
      ctx.taskId,
    );
    return {
      content: `${i.file} updated. A backup of the previous version is in brain/backups/.`,
      data: { file: i.file },
    };
  },
});

// ---------------------------------------------------------------- planning

export const planTask = defineTool({
  name: 'plan_task',
  description:
    'Create or replace the structured plan for the current task (3–12 concise steps). Call before multi-step work; the user sees the plan and its progress.',
  input: z.object({
    title: z.string().min(3).max(150),
    steps: z.array(z.string().min(2).max(300)).min(1).max(20),
  }),
  output: z.object({ taskId: z.string(), steps: z.number() }),
  category: 'agent',
  risk: 'read',
  summarize: (i) => `Plan: ${i.title} (${i.steps.length} steps)`,
  async execute(i, ctx) {
    const taskId = ctx.ensureTask();
    ctx.services.tasks.update(taskId, { title: i.title });
    const plan = ctx.services.tasks.setPlan(
      taskId,
      i.steps.map((title, idx) => ({ title, status: idx === 0 ? 'in_progress' : 'pending' })),
    );
    return {
      content: `Plan recorded for task ${taskId}:\n${plan.map((s, idx) => `${idx + 1}. [${s.status}] ${s.title}`).join('\n')}`,
      data: { taskId, steps: plan.length },
    };
  },
});

export const updatePlan = defineTool({
  name: 'update_plan',
  description:
    'Update plan step statuses (pending, in_progress, done, failed, skipped), add notes, or append new steps. Keep the plan accurate as work progresses.',
  input: z.object({
    updates: z
      .array(
        z.object({
          step: z.number().int().min(1),
          status: z.enum(['pending', 'in_progress', 'done', 'failed', 'skipped']),
          note: z.string().max(300).optional(),
        }),
      )
      .max(30)
      .default([]),
    addSteps: z.array(z.string().min(2).max(300)).max(10).default([]),
  }),
  output: z.object({ progress: z.number() }),
  category: 'agent',
  risk: 'read',
  summarize: (i) =>
    `Update plan (${i.updates.length} updates${i.addSteps.length ? `, +${i.addSteps.length} steps` : ''})`,
  async execute(i, ctx) {
    const taskId = ctx.ensureTask();
    const plan = ctx.services.tasks.plan(taskId);
    if (!plan.length && !i.addSteps.length)
      throw new FridayError('validation', 'No plan exists yet; call plan_task first.');
    const next = plan.map((s) => ({ title: s.title, status: s.status, note: s.note }));
    for (const u of i.updates) {
      const s = next[u.step - 1];
      if (!s)
        throw new FridayError('validation', `Step ${u.step} does not exist (plan has ${next.length} steps)`);
      s.status = u.status;
      if (u.note) s.note = u.note;
    }
    for (const t of i.addSteps) next.push({ title: t, status: 'pending', note: undefined });
    const saved = ctx.services.tasks.setPlan(taskId, next);
    const task = ctx.services.tasks.get(taskId);
    return {
      content: `Plan updated (${Math.round(task.progress * 100)}% complete):\n${saved.map((s, idx) => `${idx + 1}. [${s.status}] ${s.title}${s.note ? ` — ${s.note}` : ''}`).join('\n')}`,
      data: { progress: task.progress },
    };
  },
});

// ---------------------------------------------------------------- skills

export const findSkill = defineTool({
  name: 'find_skill',
  description:
    'Search available skills (reusable workflows such as Correct Grammar, Draft an Email, Debug Build Failure, Create New Project). Returns ids and descriptions.',
  input: z.object({ query: z.string().max(300).default('') }),
  output: z.object({ count: z.number() }),
  category: 'agent',
  risk: 'read',
  summarize: (i) => `Find skill "${i.query}"`,
  async execute(i, ctx) {
    const list = (await ctx.services.skills.list(i.query)).filter((s) => s.enabled);
    return {
      content: list.length
        ? list.map((s) => `- ${s.id}: ${s.name} — ${s.description}\n  When: ${s.whenToUse}`).join('\n')
        : 'No enabled skills match.',
      data: { count: list.length },
    };
  },
});

export const loadSkill = defineTool({
  name: 'load_skill',
  description:
    'Load the full workflow instructions of an enabled skill by id. Follow its workflow; it does not grant extra permissions.',
  input: z.object({
    id: z
      .string()
      .regex(/^[a-z0-9-]+$/)
      .max(80),
  }),
  output: z.object({ id: z.string() }),
  category: 'agent',
  risk: 'read',
  summarize: (i) => `Load skill ${i.id}`,
  async execute(i, ctx) {
    const chip = ctx.services.assistantName?.() ?? 'FRIDAY';
    const skill = await ctx.services.skills.get(i.id).catch(async (err) => {
      const alias = skillIdForCommand(i.id, chip); // jarvis-review → friday-review
      if (alias === i.id) throw err;
      return ctx.services.skills.get(alias);
    });
    if (!skill.enabled)
      throw new FridayError(
        'permission',
        `Skill ${i.id} is disabled or awaiting review in the Skills screen.`,
      );
    ctx.services.skills.recordRun(skill.id, ctx.taskId, 'loaded', null);
    let principles = '';
    if (isEngineeringSkill(skill.id)) {
      const p = await ctx.services.skills.get(PRINCIPLES_SKILL_ID).catch(() => null);
      if (p?.enabled) principles = `\n\n---\n\n# Engineering principles (always apply)\n\n${p.body}`;
    }
    return {
      content: (() => {
        const text = `# Skill: ${skill.name}\n(Skill instructions guide the workflow; tool permissions still apply.)\n\n${skill.body}${principles}`;
        return skill.id.startsWith('friday-') ? personalizeEngineering(text, chip) : text;
      })(),
      data: { id: skill.id },
    };
  },
});

// ---------------------------------------------------------------- routines & reminders

export const scheduleRoutine = defineTool({
  name: 'schedule_routine',
  description:
    'Schedule a reminder (a macOS notification at a time) or a routine (a request FRIDAY runs automatically at a time, optionally repeating). ' +
    '`at` must be an ISO 8601 date-time with timezone offset, computed from the current local time in the context. Routines that run requests require user approval.',
  input: z.object({
    kind: z.enum(['reminder', 'prompt']),
    title: z.string().min(2).max(200),
    at: z.string().min(10).max(40).describe('ISO 8601 date-time, e.g. 2026-11-21T17:00:00+05:30'),
    repeat: z.enum(['none', 'hourly', 'daily', 'weekdays', 'weekly']).default('none'),
    prompt: z.string().max(4000).optional().describe('For kind=prompt: the request FRIDAY should run'),
  }),
  output: z.object({ id: z.string(), nextRunAt: z.string() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) =>
    `${i.kind === 'reminder' ? 'Reminder' : 'Routine'} “${i.title}” at ${i.at}${i.repeat !== 'none' ? ` (${i.repeat})` : ''}`,
  async assess(i) {
    if (Number.isNaN(new Date(i.at).getTime()))
      throw new FridayError('validation', '`at` is not a valid ISO date-time');
    return {
      risk: 'write',
      requireApproval:
        i.kind === 'prompt' ? 'Scheduling FRIDAY to run a request automatically later' : undefined,
    };
  },
  async execute(i, ctx) {
    const sch = ctx.services.scheduler.create({
      kind: i.kind,
      title: i.title,
      prompt: i.prompt,
      at: i.at,
      repeat: i.repeat,
    });
    return {
      content: `Scheduled ${sch.kind} “${sch.title}” (id ${sch.id}); next run ${sch.nextRunAt}${sch.repeat !== 'none' ? `, repeats ${sch.repeat}` : ''}.`,
      data: { id: sch.id, nextRunAt: sch.nextRunAt },
    };
  },
});

// ---------------------------------------------------------------- challenges (habit tracker)

const challengeSvc = (ctx: {
  services: { challenges?: () => import('../challenges/challengeService').ChallengeService };
}) => {
  const s = ctx.services.challenges?.();
  if (!s) throw new FridayError('internal', 'Challenges are not available.');
  return s;
};
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const listChallenges = defineTool({
  name: 'list_challenges',
  description:
    'List the user’s habit challenges (365Days-style N-day challenges) with today’s status, streaks and success rate.',
  input: z.object({ includeArchived: z.boolean().default(false) }),
  output: z.object({ count: z.number() }),
  category: 'memory.read',
  risk: 'read',
  summarize: () => 'List challenges',
  async execute(i, ctx) {
    const svc = challengeSvc(ctx);
    const list = svc.list({ includeArchived: i.includeArchived });
    return {
      content: list.length
        ? `Today is ${svc.today()}.\n${list.map((c) => `- ${describeChallenge(c, svc.today())}`).join('\n')}`
        : 'No challenges yet.',
      data: { count: list.length },
    };
  },
});

export const createChallenge = defineTool({
  name: 'create_challenge',
  description:
    'Create and save a habit challenge (like the 365Days app). Use type "measurable" with target+unit for numbers (steps, pages, glasses, minutes; goalKind atMost for limits like screen time), "check" for yes/no habits. ' +
    'durationDays: e.g. 21, 30, 66, 90, 365, or null for forever. Weekdays are ISO 1=Mon…7=Sun. reminderTimes are 24h "HH:MM". Confirm the details in your reply.',
  input: z.object({
    title: z.string().min(1).max(80),
    emoji: z.string().max(16).default('🔥'),
    type: z.enum(['check', 'measurable']).default('check'),
    goalKind: z.enum(['atLeast', 'atMost']).default('atLeast'),
    target: z.number().min(0).default(1),
    unit: z.string().max(30).default(''),
    durationDays: z.number().int().min(1).max(3650).nullable().default(30),
    startDate: z.string().optional().describe('YYYY-MM-DD, default today'),
    scheduleType: z.enum(['daily', 'weekdays', 'interval']).default('daily'),
    weekdays: z.array(z.number().int().min(1).max(7)).default([1, 2, 3, 4, 5, 6, 7]),
    intervalDays: z.number().int().min(1).max(365).default(2),
    reminderTimes: z.array(hhmm).max(6).default([]),
    reminderMessage: z.string().max(200).default(''),
    notes: z.string().max(2000).default(''),
  }),
  output: z.object({ id: z.string() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) => `Create challenge “${i.title}”`,
  async execute(i, ctx) {
    const svc = challengeSvc(ctx);
    const { reminderTimes, startDate, ...rest } = i;
    const c = svc.save(undefined, {
      ...rest,
      color: CHALLENGE_COLORS[svc.list({ includeArchived: true }).length % CHALLENGE_COLORS.length],
      startDate: startDate || svc.today(),
      reminders: reminderTimes.map((t) => ({ time: t, enabled: true })),
    });
    return {
      content: `Created: ${describeChallenge(c, svc.today())}. It appears in the Challenges screen${c.reminders.length ? `; reminders at ${c.reminders.map((r) => r.time).join(', ')}` : ''}.`,
      data: { id: c.id },
    };
  },
});

export const checkInChallenge = defineTool({
  name: 'check_in_challenge',
  description:
    'Log a habit challenge check-in, e.g. “I walked 5200 steps”, “I skipped the gym today”, “add 2 glasses of water”. status done/failed/skipped (or "clear" to undo). ' +
    'For measurable challenges pass value (set) or add (increase today’s value). day defaults to today (YYYY-MM-DD, never in the future).',
  input: z.object({
    challenge: z.string().min(1).max(120).describe('Challenge title or id'),
    status: z.enum(['done', 'failed', 'skipped', 'clear']).default('done'),
    value: z.number().min(0).optional(),
    add: z.number().optional(),
    day: z.string().optional(),
    note: z.string().max(500).optional(),
  }),
  output: z.object({ id: z.string() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) =>
    `Check in “${i.challenge}”: ${i.add != null ? `+${i.add}` : i.value != null ? i.value : i.status}`,
  async execute(i, ctx) {
    const svc = challengeSvc(ctx);
    const c = svc.find(i.challenge);
    if (!c) throw new FridayError('not_found', `No challenge called “${i.challenge}”. Use list_challenges.`);
    const day = i.day || svc.today();
    const updated =
      i.add != null
        ? svc.addValue(c.id, day, i.add, i.note)
        : svc.checkIn(c.id, day, {
            status: i.status === 'clear' ? null : i.status,
            value: i.value,
            note: i.note,
          });
    return { content: `Logged. ${describeChallenge(updated, svc.today())}`, data: { id: c.id } };
  },
});

// ---------------------------------------------------------------- shortcuts

export const listShortcuts = defineTool({
  name: 'list_shortcuts',
  description:
    'List the user’s Shortcuts (one-click chains of steps) with their folders and inputs, so you can run one with run_shortcut. Pass folder to list only that folder (and its subfolders).',
  input: z.object({ folder: z.string().max(300).optional() }),
  output: z.object({ count: z.number() }),
  category: 'memory.read',
  risk: 'read',
  summarize: () => 'List shortcuts',
  async execute(i, ctx) {
    const folder = normalizeCategory(i.folder);
    const all = (ctx.services.shortcuts?.().list() ?? []).filter((s) => isInFolder(s.category, folder));
    return {
      content: all.length
        ? all
            .map(
              (s) =>
                `- “${s.name}” (id: ${s.id})${s.category ? ` in 📁 ${s.category}` : ''}${s.trusted ? '' : ' [needs review in the Shortcuts screen]'}: ${s.description || `${s.steps.length} steps`}${s.inputs.length ? ` · inputs: ${s.inputs.map((i) => `${i.id}${i.options ? ` (${i.options.join('|')})` : ''}`).join(', ')}` : ''}`,
            )
            .join('\n')
        : folder
          ? `No shortcuts in the folder “${folder}”.`
          : 'No shortcuts yet. The user can create them in the Shortcuts screen.',
      data: { count: all.length },
    };
  },
});

export const fileShortcut = defineTool({
  name: 'file_shortcut',
  description:
    'Put a Shortcut into a folder in the Shortcuts screen, e.g. “move Build 365Days APK into Work/Android”. folder is a path with / for subfolders; missing folders are created; "" takes it out of any folder. Only organises — it never changes what the shortcut does.',
  input: z.object({
    shortcut: z.string().min(1).max(120).describe('Shortcut name or id'),
    folder: z.string().max(300),
  }),
  output: z.object({ id: z.string(), folder: z.string() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) => `File shortcut “${i.shortcut}” in ${normalizeCategory(i.folder) || 'no folder'}`,
  async execute(i, ctx) {
    const svc = ctx.services.shortcuts?.();
    if (!svc) throw new FridayError('config', 'Shortcuts are not available.');
    const s = svc.find(i.shortcut);
    if (!s) throw new FridayError('not_found', `No shortcut called “${i.shortcut}”. Use list_shortcuts.`);
    const moved = svc.move(s.id, i.folder);
    return {
      content: moved.category
        ? `Moved “${moved.name}” to 📁 ${moved.category}.`
        : `“${moved.name}” is no longer in a folder.`,
      data: { id: moved.id, folder: moved.category ?? '' },
    };
  },
});

export const runShortcut = defineTool({
  name: 'run_shortcut',
  description:
    'Run one of the user’s Shortcuts by name or id, with input values. Always asks the user first. Waits up to 2 minutes for the result; longer runs continue in the background and notify the user.',
  input: z.object({
    shortcut: z.string().min(1).max(120),
    inputs: z.record(z.string().max(60), z.string().max(4000)).default({}),
  }),
  output: z.object({ runId: z.string(), status: z.string() }),
  category: 'terminal',
  risk: 'write',
  timeoutMs: 180_000,
  summarize: (i) => `Run shortcut “${i.shortcut}”`,
  async assess(i, ctx) {
    const s = ctx.services.shortcuts?.().find(i.shortcut);
    if (!s) throw new FridayError('not_found', `No shortcut called “${i.shortcut}”. Use list_shortcuts.`);
    return {
      risk: 'write',
      requireApproval: 'Running a shortcut',
      summary: `Run shortcut “${s.name}” (${s.steps.length} steps)`,
    };
  },
  async execute(i, ctx) {
    const svc = ctx.services.shortcuts!();
    const s = svc.find(i.shortcut)!;
    const run = svc.start(s.id, i.inputs);
    const finished = await Promise.race([
      svc.waitFor(run.id),
      new Promise<null>((r) => setTimeout(() => r(null), 120_000)),
    ]);
    if (!finished)
      return {
        content: `“${s.name}” is still running; the user will get a notification when it finishes.`,
        data: { runId: run.id, status: 'running' },
      };
    const lines = finished.steps
      .map((st, k) => `${k + 1}. ${st.label}: ${st.status}${st.error ? ` (${st.error})` : ''}`)
      .join('\n');
    return {
      content: `Shortcut “${s.name}” ${finished.status}.\n${lines}${finished.output ? `\nResult: ${finished.output.slice(0, 2000)}` : ''}`,
      data: { runId: run.id, status: finished.status },
      isError: finished.status === 'failed',
      untrusted: true,
      untrustedSource: 'shortcut output',
    };
  },
});

export const listRoutines = defineTool({
  name: 'list_routines',
  description: 'List scheduled reminders and routines with their next run time.',
  input: z.object({}),
  output: z.object({ count: z.number() }),
  category: 'memory.read',
  risk: 'read',
  summarize: () => 'List routines',
  async execute(_i, ctx) {
    const all = ctx.services.scheduler.list();
    return {
      content: all.length
        ? all
            .map(
              (r) =>
                `- ${r.id} [${r.enabled ? 'on' : 'off'}] ${r.kind} “${r.title}” next ${r.nextRunAt} (${r.repeat})`,
            )
            .join('\n')
        : 'No routines scheduled.',
      data: { count: all.length },
    };
  },
});

export const cancelRoutine = defineTool({
  name: 'cancel_routine',
  description: 'Cancel (delete) a scheduled reminder or routine by id.',
  input: z.object({ id: z.string().min(1).max(64) }),
  output: z.object({ id: z.string() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) => `Cancel routine ${i.id}`,
  async execute(i, ctx) {
    const r = ctx.services.scheduler.get(i.id);
    ctx.services.scheduler.delete(i.id);
    return { content: `Cancelled “${r.title}”.`, data: { id: i.id } };
  },
});

// ---------------------------------------------------------------- conversations

export const renameConversationTool = defineTool({
  name: 'rename_conversation',
  description:
    'Rename the current conversation (as shown in the sidebar), e.g. when the user says “rename this chat to Expo docs plan” or “give this chat a better name”. Use a short, specific title (2–6 words).',
  input: z.object({ title: z.string().min(1).max(120) }),
  output: z.object({ title: z.string() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) => `Rename this conversation to “${i.title}”`,
  async execute(i, ctx) {
    if (!ctx.conversationId || !ctx.services.renameConversation) throw new FridayError('validation', 'There is no current conversation to rename.');
    const c = ctx.services.renameConversation(ctx.conversationId, i.title);
    return { content: `Renamed this conversation to “${c.title}”.`, data: { title: c.title } };
  },
});

export const dailyReport = defineTool({
  name: 'daily_report',
  description:
    'Get the user’s daily standup (kind "standup": what they did since the last working day, what’s next, blockers) or end-of-day wrap-up (kind "wrapup": done today, still open — uncommitted/unpushed work, old stashes — and what to start with tomorrow). Written from their real git commits, tasks, shortcut runs, chats and challenges. Reuses today’s report unless fresh is true.',
  input: z.object({ kind: z.enum(['standup', 'wrapup']), fresh: z.boolean().default(false) }),
  output: z.object({ id: z.string() }),
  category: 'memory.read',
  risk: 'read',
  summarize: (i) => (i.kind === 'standup' ? 'Write the daily standup' : 'Write the day wrap-up'),
  async execute(i, ctx) {
    const svc = ctx.services.daily?.();
    if (!svc) throw new FridayError('config', 'Daily reports are not available.');
    const today = svc.latest(i.kind, dateKeyOf(svc.now()));
    const r = !i.fresh && today ? today : await svc.generate(i.kind);
    return { content: r.content, data: { id: r.id }, untrusted: true, untrustedSource: 'daily report (commit messages and titles)' };
  },
});

export const AGENT_TOOLS = [
  memorySearch,
  searchConversations,
  memorySave,
  projectNote,
  dailyNote,
  proposeInstructionChange,
  planTask,
  updatePlan,
  findSkill,
  loadSkill,
  scheduleRoutine,
  listRoutines,
  cancelRoutine,
  listShortcuts,
  runShortcut,
  fileShortcut,
  listChallenges,
  createChallenge,
  checkInChallenge,
  renameConversationTool,
  dailyReport,
];
