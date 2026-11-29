import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { AGENT_ROLES, ENGINEERING_STAGES, ENGINEERING_WORKFLOWS, type EngineeringAgent } from '@shared/engineering';
import { FridayError, isCancelled } from '../core/errors';
import { newId, nowIso, truncate } from '../core/util';
import { agentPrompt, ownsPath, parseFindings, planBatch, ROLE_TOOLS, type SubAgentSpec } from '../agent/subagents';
import { PRINCIPLES_SKILL_ID } from '../skills/engineeringSkills';
import { platformInventory } from '../engineering/platforms';
import { unifiedDiff } from '../core/diff';
import { knowledgeBlock } from '../knowledge/retrieval';
import { defineTool } from './types';

const engineering = (ctx: { services: { engineering?: () => import('../engineering/engineeringService').EngineeringService } }) => {
  const e = ctx.services.engineering?.();
  if (!e) throw new FridayError('internal', 'Engineering Mode is not available here.');
  return e;
};

export const engineeringStage = defineTool({
  name: 'engineering_stage',
  description:
    'Engineering Mode: record the current pipeline stage (understand, inspect, identify, workflow, plan, approval, implement, test, review, verify, report, reflect) and, once chosen, the workflow. Each call is a checkpoint the session can resume from; the user follows it on the Engineering screen.',
  input: z.object({
    stage: z.enum(ENGINEERING_STAGES),
    workflow: z.enum(ENGINEERING_WORKFLOWS).optional(),
    note: z.string().max(500).optional().describe('One line: what you are doing in this stage'),
  }),
  output: z.object({ sessionId: z.string(), stage: z.string(), workflow: z.string().nullable() }),
  category: 'agent',
  risk: 'read',
  summarize: (i) => `Stage: ${i.stage}${i.workflow ? ` (${i.workflow})` : ''}`,
  async execute(i, ctx) {
    const s = engineering(ctx).setStage(ctx.ensureTask(), i);
    return {
      content: `Checkpoint saved: stage "${s.stage}", workflow ${s.workflow ?? 'not chosen yet'}.`,
      data: { sessionId: s.id, stage: s.stage, workflow: s.workflow },
    };
  },
});

/** Canonical absolute path (symlinks resolved, also for files that don't exist yet). */
async function canonical(p: string): Promise<string> {
  const real = await fs.realpath(p).catch(() => null);
  if (real) return real;
  const parent = await fs.realpath(path.dirname(p)).catch(() => path.dirname(p));
  return path.join(parent, path.basename(p));
}

const MAX_AGENTS = 6;
const REPORT_CHARS = 8_000;

export const delegateAgents = defineTool({
  name: 'delegate_agents',
  description:
    'Engineering Mode: run specialist agents and get their reports. Roles: architect (design, read-only), developer (implements; may only write the files you list for it), reviewer (independent review, read-only), tester (runs tests/builds, no source edits), security (security review, read-only). ' +
    'Each brief must stand alone (goal, scope, how to verify, what to report). FRIDAY runs agents in parallel only when it is safe — read-only roles together, developers only with separate files — and says how they ran. Agents use the same permissions and approvals as you.',
  input: z.object({
    agents: z
      .array(
        z.object({
          role: z.enum(AGENT_ROLES),
          brief: z.string().min(20).max(8000),
          files: z.array(z.string().min(1).max(4096)).max(50).default([]).describe('Developer only: the files (or folders ending in /) it may write'),
        }),
      )
      .min(1)
      .max(MAX_AGENTS),
    context: z.string().max(12_000).optional().describe('Shared context every agent receives (goal, plan, decisions so far)'),
  }),
  output: z.object({ agents: z.number(), parallel: z.boolean() }),
  category: 'agent',
  risk: 'read',
  timeoutMs: 4 * 3_600_000,
  summarize: (i) => `Delegate to ${i.agents.map((a) => a.role).join(', ')}`,
  logInput: (i) => ({ agents: i.agents.map((a) => ({ role: a.role, files: a.files.length })) }),
  async execute(i, ctx) {
    if (!ctx.agents) throw new FridayError('config', 'Specialist agents are only available inside a chat run.');
    const taskId = ctx.ensureTask();
    const session = ctx.services.engineering?.().forTask(taskId) ?? null;

    // Writers' files: canonical, inside authorized folders.
    const specs: SubAgentSpec[] = [];
    for (const a of i.agents) {
      if (a.role !== 'developer' && a.files.length) throw new FridayError('validation', `Only developer agents get files to write (the ${a.role} is read-only).`);
      const files: string[] = [];
      for (const f of a.files) {
        const abs = await canonical(path.resolve(ctx.cwd, f));
        if (!ctx.services.pathGuard.isAuthorized(abs)) throw new FridayError('permission', `${f} is outside the authorized directories.`);
        files.push(f.endsWith('/') ? abs + '/' : abs);
      }
      specs.push({ role: a.role, brief: a.brief, files });
    }
    const plan = planBatch(specs);
    // Relevant, project-scoped knowledge (previous decisions, similar bugs and fixes, related files)
    // goes to every agent once, within a small budget.
    let sharedContext = i.context;
    const kg = ctx.services.knowledge?.();
    if (kg && ctx.services.settings().knowledge.enabled && ctx.services.settings().knowledge.engineeringContext) {
      const answer = await kg.query({ text: `${i.context ?? ''} ${i.agents.map((a) => a.brief).join(' ')}`.slice(0, 2000), projectId: ctx.projectId ?? undefined, limit: 6 }).catch(() => null);
      const block = answer ? knowledgeBlock(answer, 3000) : '';
      if (block) sharedContext = `${sharedContext ? `${sharedContext}\n\n` : ''}Relevant knowledge from the knowledge graph (unverified unless marked derived):\n${block}`;
    }
    const principles = await ctx.services.skills
      .get(PRINCIPLES_SKILL_ID)
      .then((p) => (p.enabled ? p.body : ''))
      .catch(() => '');

    const batch = newId();
    const records: EngineeringAgent[] = specs.map((s) => ({
      id: newId(),
      role: s.role,
      brief: truncate(s.brief, 2000),
      files: s.files,
      status: 'queued',
      summary: null,
      error: null,
      batch,
      parallel: plan.parallel,
      toolCalls: 0,
      startedAt: null,
      finishedAt: null,
    }));
    if (session) ctx.services.engineering!().addAgents(session.id, records);
    const update = (idx: number, patch: Partial<EngineeringAgent>) => {
      Object.assign(records[idx]!, patch);
      if (session) ctx.services.engineering!().updateAgent(session.id, records[idx]!.id, patch);
    };

    const runOne = async (spec: SubAgentSpec): Promise<void> => {
      const idx = specs.indexOf(spec);
      update(idx, { status: 'running', startedAt: nowIso() });
      ctx.progress?.(`${spec.role} agent working`);
      const { system, prompt } = agentPrompt(spec, { principles, sharedContext, cwd: ctx.cwd });
      try {
        const r = await ctx.agents!.run(
          {
            role: spec.role,
            system,
            prompt,
            // Every role may read from enabled connectors (e.g. the Jira ticket); none may write to them.
            allowedTools: [...ROLE_TOOLS[spec.role], ...(ctx.services.connectors?.().readOnlyToolNames() ?? [])],
            canWrite: spec.role === 'developer' ? async (p) => ownsPath(spec.files, await canonical(p)) : async () => false,
            onToolCall: () => update(idx, { toolCalls: records[idx]!.toolCalls + 1 }),
          },
          ctx.signal,
        );
        update(idx, { status: 'done', summary: r.text || '(no report)', finishedAt: nowIso() });
        if (session && (spec.role === 'reviewer' || spec.role === 'security'))
          ctx.services.engineering!().addFindings(session.id, parseFindings(r.text, spec.role));
      } catch (err) {
        const cancelled = isCancelled(err) || ctx.signal.aborted;
        update(idx, { status: cancelled ? 'cancelled' : 'failed', error: (err as Error).message, finishedAt: nowIso() });
        if (cancelled) throw err;
      }
    };

    for (const phase of plan.phases) {
      await Promise.all(
        phase.map(async (lane) => {
          for (const spec of lane) await runOne(spec);
        }),
      );
    }

    const lines = [`Ran ${specs.length} agent(s): ${plan.reason}.`, ''];
    for (const r of records) {
      lines.push(`## ${r.role} — ${r.status} (${r.toolCalls} tool call${r.toolCalls === 1 ? '' : 's'})`);
      if (r.files.length) lines.push(`Owned files: ${r.files.join(', ')}`);
      lines.push(r.status === 'done' ? truncate(r.summary ?? '', REPORT_CHARS) : `Error: ${r.error ?? 'unknown'}`, '');
    }
    lines.push('Treat these reports as claims to check: what they say they ran is in the tool log above; verify important results yourself.');
    return {
      content: lines.join('\n'),
      data: { agents: specs.length, parallel: plan.parallel },
      untrusted: true,
      untrustedSource: 'specialist agent reports',
      isError: records.every((r) => r.status === 'failed'),
    };
  },
});

export const platformInventoryTool = defineTool({
  name: 'platform_inventory',
  description:
    'Find which platforms a codebase contains (Android, iOS, Flutter, React Native, Web), where each lives, the files that identify it, and how many source and test files each has. Use before a cross-platform parity analysis.',
  input: z.object({ path: z.string().min(1).max(4096).describe('Folder to scan (project root or monorepo)') }),
  output: z.object({ platforms: z.array(z.string()), filesScanned: z.number() }),
  category: 'fs.read',
  risk: 'read',
  timeoutMs: 120_000,
  summarize: (i) => `Platform inventory of ${i.path}`,
  async assess(i, ctx) {
    const c = await ctx.services.pathGuard.check(i.path, ctx.cwd);
    if (!c.exists) throw new FridayError('not_found', `${i.path} does not exist.`);
    return { risk: 'read' };
  },
  async execute(i, ctx) {
    const root = (await ctx.services.pathGuard.check(i.path, ctx.cwd)).resolved;
    const inv = await platformInventory(root);
    const lines = [`Scanned ${inv.filesScanned} files in ${root}${inv.truncated ? ' (truncated: the folder is very large)' : ''}.`];
    if (!inv.platforms.length) lines.push('No Android, iOS, Flutter, React Native or Web project markers found.');
    for (const p of inv.platforms) {
      lines.push(
        '',
        `## ${p.platform}`,
        `- Where: ${p.roots.join(', ')}`,
        `- Identified by: ${p.evidence.join(', ')}`,
        `- Source files: ${p.sourceFiles} (${Object.entries(p.languages).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}) · test files: ${p.testFiles}`,
        `- Start reading: ${p.samples.join(', ') || '—'}`,
      );
    }
    return { content: lines.join('\n'), data: { platforms: inv.platforms.map((p) => p.platform), filesScanned: inv.filesScanned }, untrusted: true, untrustedSource: 'file listing' };
  },
});

export const saveSkill = defineTool({
  name: 'save_skill',
  description:
    'Save a reusable skill (a SKILL.md with frontmatter: name, description, when_to_use, inputs, tools, permissions, outputs, validation; then Purpose / Input requirements / Execution workflow / Expected output / Verification criteria). Always asks the user to approve the exact content. Skills requesting terminal, network, git or dependency permissions stay disabled until the user reviews them in Skills.',
  input: z.object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,59}$/).describe('lowercase-hyphenated id, e.g. release-android-build'),
    content: z.string().min(50).max(40_000),
  }),
  output: z.object({ id: z.string(), enabled: z.boolean(), requiresReview: z.boolean() }),
  category: 'fs.write',
  risk: 'write',
  summarize: (i) => `Save skill ${i.id}`,
  logInput: (i) => ({ id: i.id, chars: i.content.length }),
  async assess(i, ctx) {
    const existing = await ctx.services.skills.get(i.id).catch(() => null);
    const preview = existing ? unifiedDiff(existing.body, i.content, `${i.id}/SKILL.md`, `${i.id}/SKILL.md`).diff : i.content;
    return {
      risk: 'write',
      summary: `${existing ? 'Update' : 'Create'} skill “${i.id}”`,
      requireApproval: 'Saving a skill changes how FRIDAY works in future tasks',
      preview,
    };
  },
  async execute(i, ctx) {
    const s = await ctx.services.skills.saveProposed(i.id, i.content);
    return {
      content: s.enabled
        ? `Saved skill ${s.id} (“${s.name}”). It is enabled and can be used with /${s.id}.`
        : `Saved skill ${s.id} (“${s.name}”). It requests elevated permissions (${s.permissions.join(', ')}), so it stays disabled until the user reviews it in Skills.`,
      data: { id: s.id, enabled: s.enabled, requiresReview: s.requiresReview },
    };
  },
});

export const ENGINEERING_TOOLS = [engineeringStage, delegateAgents, platformInventoryTool, saveSkill];
