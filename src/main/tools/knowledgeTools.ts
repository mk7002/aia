import { z } from 'zod';
import { CATEGORY_LABELS, ENTITY_TYPES, KNOWLEDGE_CATEGORIES } from '@shared/knowledge';
import { FridayError } from '../core/errors';
import { knowledgeBlock } from '../knowledge/retrieval';
import { defineTool, type ToolContext } from './types';

const service = (ctx: ToolContext) => {
  const k = ctx.services.knowledge?.();
  if (!k || !ctx.services.settings().knowledge.enabled) throw new FridayError('config', 'The knowledge graph is turned off (Settings → Memory).');
  return k;
};

export const knowledgeQuery = defineTool({
  name: 'knowledge_query',
  description:
    'Ask FRIDAY’s knowledge graph a question about past work: why something was changed, which files changed for a feature, whether an error was seen before, which decisions affect a module, what was completed in a period. ' +
    'Combines keyword, fuzzy and graph search over projects, files, symbols, commits, tasks, conversations, decisions and extracted knowledge, with time filters ("last month") and citations. By default limited to the current project.',
  input: z.object({
    question: z.string().min(3).max(2000),
    allProjects: z.boolean().default(false).describe('Search every project (default: only the current project and global records)'),
    types: z.array(z.enum(ENTITY_TYPES)).max(10).optional(),
    limit: z.number().int().min(1).max(30).default(12),
  }),
  output: z.object({ hits: z.number(), intent: z.string() }),
  category: 'memory.read',
  risk: 'read',
  summarize: (i) => `Knowledge: ${i.question.slice(0, 80)}`,
  async execute(i, ctx) {
    const a = await service(ctx).query({ text: i.question, projectId: i.allProjects ? null : (ctx.projectId ?? undefined), types: i.types, limit: i.limit });
    const lines = [`Intent: ${a.intent}${a.interpreted.since ? ` · since ${a.interpreted.since.slice(0, 10)}` : ''}${a.interpreted.until ? ` · until ${a.interpreted.until.slice(0, 10)}` : ''}${a.interpreted.projectName ? ` · project ${a.interpreted.projectName}` : ''}`];
    const block = knowledgeBlock(a, 9000);
    lines.push(block || 'No matching records in the knowledge graph.');
    if (a.messages.length) lines.push('', 'Past conversations:', ...a.messages.map((m) => `- [conversation:${m.conversationId}] ${m.title}: ${m.snippet}`));
    if (a.notes.length) lines.push('', ...a.notes.map((n) => `(${n})`));
    return { content: lines.join('\n'), data: { hits: a.hits.length, intent: a.intent }, untrusted: true, untrustedSource: 'knowledge graph records' };
  },
});

export const knowledgeRecord = defineTool({
  name: 'knowledge_record',
  description:
    `Record a durable piece of knowledge from the current task in FRIDAY’s knowledge graph: ${KNOWLEDGE_CATEGORIES.map((c) => `${c} (${CATEGORY_LABELS[c]})`).join(', ')}. ` +
    'Use for things worth knowing in six months (a decision and its reason, a root cause and its fix, a lesson). It is deduplicated, linked to the task, files and features, and marked as recorded by an agent (not a verified fact). It does not change MEMORY.md.',
  input: z.object({
    category: z.enum(KNOWLEDGE_CATEGORIES),
    title: z.string().min(5).max(200),
    detail: z.string().max(2000).default(''),
    confidence: z.number().min(0).max(1).default(0.8),
    files: z.array(z.string().max(500)).max(10).default([]),
    features: z.array(z.string().max(80)).max(5).default([]),
    solves: z.string().max(200).optional().describe('For a solution: the problem it fixes'),
  }),
  output: z.object({ id: z.string(), merged: z.boolean() }),
  category: 'memory.write',
  risk: 'write',
  summarize: (i) => `Record ${i.category}: ${i.title.slice(0, 80)}`,
  async execute(i, ctx) {
    const taskId = ctx.ensureTask();
    const sources = [{ type: 'task' as const, ref: taskId }, ...(ctx.conversationId ? [{ type: 'conversation' as const, ref: ctx.conversationId }] : [])];
    const r = service(ctx).record({ ...i, confidence: Math.min(i.confidence, 0.9), projectId: ctx.projectId, provenance: 'agent', sources });
    return {
      content: r.merged ? `Merged into an existing record [kg:${r.entity.id}] (seen ${String(r.entity.props.seen)} times).` : `Recorded [kg:${r.entity.id}] ${r.entity.name}.`,
      data: { id: r.entity.id, merged: r.merged },
    };
  },
});

export const KNOWLEDGE_TOOLS = [knowledgeQuery, knowledgeRecord];
