import { z } from 'zod';
import type { EntityType, KgEntity, KnowledgeAnswer, KnowledgeHit, KnowledgeQuery, RelationType } from '@shared/knowledge';
import type { FridayApp } from '../services/app';
import { ftsQuery } from '../db/database';
import { similarity } from '../brain/memoryFile';
import { truncate } from '../core/util';
import type { GraphStore } from './graphStore';

// Unified retrieval: keyword (FTS5 over the graph, messages and MEMORY.md/knowledge index), fuzzy
// matching, optional model-assisted query expansion, graph traversal, and project / time / source
// filters. Natural-language questions are mapped to an intent that decides which relationships to
// follow. Everything returned carries its source for citation.

/** Pluggable semantic index. No backend FRIDAY talks to provides embeddings today, so none is registered. */
export interface SemanticIndex {
  search(text: string, opts: { projectId?: string | null; limit: number }): Promise<Array<{ entityId: string; score: number }>>;
}

type Intent = KnowledgeAnswer['intent'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** "last month", "yesterday", "last 3 weeks", "in March", "since 2026-10-01" → a date range. */
export function parseTimeRange(text: string, now = new Date()): { since?: string; until?: string } {
  const t = text.toLowerCase();
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const iso = (d: Date) => d.toISOString();
  const today = day(now);
  if (/\btoday\b/.test(t)) return { since: iso(today) };
  if (/\byesterday\b/.test(t)) return { since: iso(new Date(today.getTime() - 86_400_000)), until: iso(today) };
  if (/\bthis week\b/.test(t)) return { since: iso(new Date(today.getTime() - ((today.getDay() + 6) % 7) * 86_400_000)) };
  if (/\blast week\b/.test(t)) {
    const monday = new Date(today.getTime() - ((today.getDay() + 6) % 7) * 86_400_000);
    return { since: iso(new Date(monday.getTime() - 7 * 86_400_000)), until: iso(monday) };
  }
  if (/\bthis month\b/.test(t)) return { since: iso(new Date(now.getFullYear(), now.getMonth(), 1)) };
  if (/\blast month\b/.test(t)) return { since: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), until: iso(new Date(now.getFullYear(), now.getMonth(), 1)) };
  if (/\bthis year\b/.test(t)) return { since: iso(new Date(now.getFullYear(), 0, 1)) };
  const n = /\b(?:last|past)\s+(\d+)\s+(day|week|month)s?\b/.exec(t);
  if (n) {
    const days = Number(n[1]) * (n[2] === 'day' ? 1 : n[2] === 'week' ? 7 : 30);
    return { since: iso(new Date(today.getTime() - days * 86_400_000)) };
  }
  const since = /\bsince\s+(\d{4}-\d{2}-\d{2})\b/.exec(t);
  if (since) return { since: new Date(since[1]!).toISOString() };
  const m = new RegExp(`\\bin\\s+(${MONTHS.join('|')})\\b`).exec(t);
  if (m) {
    const mi = MONTHS.indexOf(m[1]!);
    const year = mi > now.getMonth() ? now.getFullYear() - 1 : now.getFullYear();
    return { since: iso(new Date(year, mi, 1)), until: iso(new Date(year, mi + 1, 1)) };
  }
  return {};
}

export function detectIntent(text: string): Intent {
  const t = text.toLowerCase();
  if (/\b(which|what)\s+files?\b.*\b(modif|chang|touch|edit)/.test(t) || /\bfiles?\s+(were\s+)?(modified|changed|touched)\b/.test(t)) return 'files_modified';
  if (/\b(seen|encountered|had|hit|got)\b.*\b(error|exception|crash|bug|failure|issue)\b.*\b(before|previously|again)\b/.test(t) || /\bthis error\b/.test(t)) return 'error_seen';
  if (/\bdecisions?\b/.test(t)) return 'decisions';
  if (/\b(what|which)\s+(work|tasks?)\b.*\b(done|completed|finished)\b/.test(t) || /\bwork\s+(was\s+)?(done|completed)\b/.test(t)) return 'work_done';
  if (/^\s*why\b/.test(t)) return 'why';
  return 'general';
}

/** Words that steer the query but aren't what it's about. */
const QUERY_NOISE = /\b(why|did|we|which|what|files?|were|was|modified|changed|when|implemented|have|has|encountered|seen|this|error|before|affect|affects|decisions?|work|completed|done|on|project|last|month|week|year|today|yesterday|in|the|a|an|module|architectural|previously|again)\b/gi;

export class KnowledgeRetriever {
  semantic: SemanticIndex | null = null;

  constructor(
    private readonly app: FridayApp,
    private readonly store: GraphStore,
  ) {}

  private detectProject(text: string): { id: string; name: string } | null {
    const t = text.toLowerCase();
    for (const p of this.app.projects.list()) if (p.name.length >= 3 && new RegExp(`\\b${p.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t)) return { id: p.id, name: p.name };
    // Platform words name a project when exactly one project matches (e.g. "Android").
    for (const word of ['android', 'ios', 'flutter', 'web']) {
      if (!new RegExp(`\\b${word}\\b`).test(t)) continue;
      const matches = this.app.projects.list().filter((p) => p.name.toLowerCase().includes(word) || p.technologies.some((x) => x.toLowerCase().includes(word)));
      if (matches.length === 1) return { id: matches[0]!.id, name: matches[0]!.name };
    }
    return null;
  }

  private async expand(text: string): Promise<string[]> {
    const status = await this.app.providerStatus();
    if (!status.configured) return [];
    const out = await this.app.provider.generateStructuredOutput(
      {
        model: this.app.settings.get().ai.model,
        system: 'Give up to 8 short search terms (synonyms, related technical terms, likely identifiers) that would find records about the question in a software project history. Terms only.',
        messages: [{ role: 'user', content: [{ type: 'text', text }] }],
        maxTokens: 300,
      },
      z.object({ terms: z.array(z.string().max(40)).max(8) }),
    );
    return out.terms;
  }

  async query(q: KnowledgeQuery, now = new Date()): Promise<KnowledgeAnswer> {
    const started = Date.now();
    const notes: string[] = [];
    const intent = detectIntent(q.text);
    const time = q.since || q.until ? { since: q.since, until: q.until } : parseTimeRange(q.text, now);
    const detected = q.projectId === undefined ? this.detectProject(q.text) : null;
    const projectId = q.projectId !== undefined ? q.projectId : (detected?.id ?? undefined);
    const limit = Math.min(q.limit ?? 15, 50);
    const topic = q.text.replace(QUERY_NOISE, ' ').replace(/\s+/g, ' ').trim() || q.text;
    // A project-scoped query only sees that project's records plus global ones — never another project's.
    const scope = projectId ? { projectId, includeGlobal: true } : {};

    let terms = topic;
    if (q.expand) {
      try {
        const extra = await this.expand(q.text);
        if (extra.length) {
          terms = `${topic} ${extra.join(' ')}`;
          notes.push(`Expanded with: ${extra.join(', ')}`);
        }
      } catch (err) {
        notes.push(`Query expansion unavailable: ${(err as Error).message}`);
      }
    }
    if (!this.semantic) notes.push('Semantic (embedding) search is not available: the Claude backends FRIDAY uses do not provide embeddings. Using keyword, fuzzy and graph search.');

    const hits = new Map<string, KnowledgeHit>();
    const add = (e: KgEntity, score: number, reason: string, via?: KnowledgeHit['via'], fromGraph = false) => {
      if (e.status !== 'active') return;
      if (projectId && e.projectId && e.projectId !== projectId) return;
      // Records reached through the graph may be of another type than the ones searched (e.g. files).
      if (!fromGraph && q.types?.length && !q.types.includes(e.type)) return;
      if (q.categories?.length && (!e.category || !q.categories.includes(e.category))) return;
      if (time.since && e.observedAt < time.since) return;
      if (time.until && e.observedAt >= time.until) return;
      const s = score * (0.5 + e.confidence / 2);
      const cur = hits.get(e.id);
      if (cur) {
        cur.score += s * 0.5;
        if (!cur.reasons.includes(reason)) cur.reasons.push(reason);
      } else hits.set(e.id, { entity: e, score: s, reasons: [reason], via });
    };

    const typesFor: Record<Intent, EntityType[] | undefined> = {
      files_modified: ['task', 'commit', 'conversation', 'knowledge', 'feature', 'decision'],
      error_seen: ['knowledge', 'bug', 'task', 'commit', 'conversation'],
      decisions: ['decision', 'knowledge', 'feature', 'file', 'class', 'function', 'project'],
      work_done: ['task', 'commit'],
      why: ['decision', 'knowledge', 'commit', 'conversation', 'task'],
      general: undefined,
    };

    // 1. Keyword (FTS) over graph records.
    const match = ftsQuery(terms, 16);
    if (match) {
      for (const { entity, rank } of this.store.searchEntities(match, { ...scope, types: q.types ?? typesFor[intent], since: time.since, until: time.until, limit: limit * 3 })) add(entity, 1 / (rank + 1), 'keyword');
    }
    // 2. Semantic index, when one is registered.
    if (this.semantic) {
      for (const s of await this.semantic.search(terms, { projectId, limit })) {
        const e = this.store.getEntity(s.entityId);
        if (e) add(e, s.score, 'semantic');
      }
    }
    // 3. Fuzzy match over recent records when keywords found little (typos, word forms).
    if (hits.size < limit) {
      for (const e of this.store.listEntities({ ...scope, types: (q.types ?? typesFor[intent] ?? ['knowledge', 'decision', 'task', 'commit', 'bug', 'feature']).filter((x) => x !== 'file'), since: time.since, until: time.until, limit: 1500 })) {
        const s = similarity(topic, `${e.name} ${e.summary}`);
        if (s >= 0.25) add(e, s * 0.8, 'fuzzy');
      }
    }
    // 4. Time-based: "what was completed last month" with no topic words.
    if (intent === 'work_done') {
      for (const e of this.store.listEntities({ ...scope, types: ['task', 'commit'], since: time.since, until: time.until, limit: 200 })) {
        if (e.type === 'task' && e.props.status !== 'completed') continue;
        add(e, 0.6, 'in time range');
      }
    }

    // 5. Graph traversal from the best matches, following the relationships the question is about.
    const follow: Record<Intent, RelationType[]> = {
      files_modified: ['TASK_MODIFIES_FILE', 'COMMIT_MODIFIES_FILE', 'CONVERSATION_HAS_TASK', 'KNOWLEDGE_ABOUT', 'DECISION_AFFECTS_FILE'],
      error_seen: ['SOLUTION_FOR', 'BUG_FIXED_BY_COMMIT', 'KNOWLEDGE_FROM', 'BUG_IN_FILE'],
      decisions: ['DECISION_AFFECTS_FEATURE', 'DECISION_AFFECTS_FILE', 'DECISION_AFFECTS_PROJECT', 'FILE_DEFINES_SYMBOL', 'CONFLICTS_WITH', 'SUPERSEDES'],
      work_done: ['TASK_BELONGS_TO_PROJECT', 'COMMIT_BELONGS_TO_PROJECT', 'TASK_MODIFIES_FILE'],
      why: ['DECISION_AFFECTS_FEATURE', 'DECISION_AFFECTS_FILE', 'KNOWLEDGE_FROM', 'BUG_FIXED_BY_COMMIT', 'COMMIT_MODIFIES_FILE'],
      general: [],
    };
    const seeds = [...hits.values()].sort((a, b) => b.score - a.score).slice(0, 8);
    for (const seed of seeds) {
      const slice = this.store.neighbors(seed.entity.id, { limit: 40, types: follow[intent].length ? follow[intent] : undefined });
      for (const edge of slice.edges) {
        const otherId = edge.fromId === seed.entity.id ? edge.toId : edge.fromId;
        const other = slice.nodes.find((n) => n.id === otherId);
        if (!other) continue;
        // "Which files…": the files are the answer, so they rank above the task that led to them.
        const weight = intent === 'files_modified' && other.type === 'file' ? 1.1 : intent === 'decisions' && (other.type === 'decision' || other.category === 'decision') ? 1.0 : 0.5;
        if (intent === 'files_modified' && other.type !== 'file' && edge.type !== 'CONVERSATION_HAS_TASK') continue;
        add(other, seed.score * weight * edge.confidence, `graph via ${edge.type}`, { relation: edge.type, from: seed.entity.name }, true);
        // Second hop for conversation → task → file.
        if (intent === 'files_modified' && other.type === 'task') {
          for (const e2 of this.store.neighbors(other.id, { limit: 40, types: ['TASK_MODIFIES_FILE'] }).nodes.filter((n) => n.type === 'file'))
            add(e2, seed.score * 0.9, 'graph via TASK_MODIFIES_FILE', { relation: 'TASK_MODIFIES_FILE', from: other.name }, true);
        }
      }
    }

    // 6. Conversation messages (cited, never stored as memories) and existing MEMORY.md / knowledge index.
    const projectConversations = projectId ? new Set(this.app.conversations.list({ projectId, limit: 500 }).map((c) => c.id)) : null;
    const messages = this.app.conversations
      .searchMessages(intent === 'error_seen' ? q.text : terms, 20)
      .filter((m) => !projectConversations || projectConversations.has(m.refId ?? ''))
      .slice(0, 6)
      .map((m) => ({ conversationId: m.refId ?? '', messageId: m.id, title: m.title, snippet: truncate(m.snippet, 300), createdAt: '' }));
    const mem = this.app.memory.retrieve(terms, { projectId: projectId ?? null, limit: 6, tokenBudget: 3000, allProjects: !projectId });
    // FRIDAY's own skill instructions are indexed for skill matching, not project history.
    const memories = mem.hits.filter((h) => h.sourceType !== 'skill').map((h) => ({ id: h.refId ?? h.id, sourceType: h.sourceType, path: h.path ?? '', title: h.title, snippet: truncate(h.snippet, 300) }));

    const ranked = [...hits.values()].sort((a, b) => b.score - a.score).slice(0, limit);
    return {
      query: q.text,
      intent,
      interpreted: { ...time, projectId: projectId ?? null, projectName: detected?.name, types: q.types ?? typesFor[intent] },
      hits: ranked,
      messages,
      memories,
      tookMs: Date.now() - started,
      notes,
    };
  }
}

/** A compact, cited block for prompts (Engineering Mode, agents), bounded by a character budget. */
export function knowledgeBlock(a: KnowledgeAnswer, maxChars = 5000): string {
  const lines: string[] = [];
  for (const h of a.hits) {
    const e = h.entity;
    const src = e.sources[0];
    const cite = src ? `${src.type}:${src.label ?? src.ref}`.slice(0, 80) : e.type;
    const kind = e.category ? `${e.type}/${e.category}` : e.type;
    lines.push(`- [kg:${e.id}] (${kind}, ${e.provenance}, confidence ${e.confidence.toFixed(1)}) ${e.name}${e.summary ? ` — ${e.summary.replace(/\s+/g, ' ').slice(0, 220)}` : ''} [source: ${cite}]${h.via ? ` (via ${h.via.relation} from "${h.via.from.slice(0, 40)}")` : ''}`);
  }
  for (const m of a.memories) lines.push(`- [memory:${m.id}] ${m.title}: ${m.snippet.replace(/\s+/g, ' ').slice(0, 200)}`);
  let out = '';
  for (const l of lines) {
    if (out.length + l.length > maxChars) break;
    out += `${l}\n`;
  }
  return out.trim();
}
