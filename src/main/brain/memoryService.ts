import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { KnowledgeHit, MemoryEntry, MemoryKind, MemorySaveResult, MemoryStatus } from '@shared/types';
import { ftsQuery, type Db } from '../db/database';
import { FridayError } from '../core/errors';
import { redact } from '../core/redact';
import { newId, nowIso, atomicWrite, estimateTokens } from '../core/util';
import type { Logger } from '../core/logger';
import { BrainStore } from './brainStore';
import {
  assignMissingIds,
  chunkMarkdown,
  insertEntry,
  kindForSection,
  parseMemoryFile,
  removeEntry,
  replaceEntry,
  sanitizeEntryText,
  sectionForKind,
  similarity,
} from './memoryFile';

type Row = Record<string, unknown>;
const GLOBAL_FILE = 'MEMORY.md';
const CONFLICT_THRESHOLD = 0.45;
const MAX_MEMORY_CHARS = 1000;

const PROJECT_SECTION_FOR_KIND: Record<MemoryKind, string> = {
  preference: 'Decisions',
  convention: 'Decisions',
  decision: 'Decisions',
  command: 'Build & test commands',
  fact: 'Discoveries',
  context: 'Discoveries',
};

const toEntry = (r: Row): MemoryEntry => ({
  id: String(r.id),
  kind: r.kind as MemoryKind,
  content: String(r.content),
  scope: r.scope as MemoryEntry['scope'],
  projectId: r.project_id == null ? null : String(r.project_id),
  source: String(r.source),
  status: r.status as MemoryStatus,
  supersededBy: r.superseded_by == null ? null : String(r.superseded_by),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
  lastUsedAt: r.last_used_at == null ? null : String(r.last_used_at),
  useCount: Number(r.use_count),
});

export interface SaveOptions {
  projectId?: string | null;
  replaces?: string;
  section?: string;
  /** Store as pending until the user approves (used by the approval workflow). */
  pending?: boolean;
  origin?: { type: string; ref?: string | null };
}

export interface RetrievedContext {
  preferences: MemoryEntry[];
  hits: KnowledgeHit[];
  tokens: number;
}

/**
 * Long-term memory. Markdown files (MEMORY.md and projects/<slug>/KNOWLEDGE.md) are the
 * source of truth; SQLite holds an FTS index plus metadata (timestamps, usage, provenance,
 * superseded history). `sync()` reconciles the index with the files, so edits made in a
 * text editor are picked up.
 */
export class MemoryService {
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: Db,
    readonly store: BrainStore,
    private readonly logger: Logger,
  ) {}

  /** Serialize file mutations so concurrent saves never clobber each other. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  // ---------------------------------------------------------------- sync / indexing

  async sync(): Promise<{ entries: number; chunks: number }> {
    return this.exclusive(async () => {
      const projectFiles = await this.store.projectKnowledgeFiles();
      const memoryFiles: Array<{ rel: string; projectId: string | null }> = [{ rel: GLOBAL_FILE, projectId: null }];
      for (const [projectId, rel] of projectFiles) memoryFiles.push({ rel, projectId });

      let entryCount = 0;
      for (const f of memoryFiles) entryCount += await this.syncMemoryFile(f.rel, f.projectId);
      const chunks = await this.indexKnowledge(projectFiles);
      await this.writeIndexSummary();
      return { entries: entryCount, chunks };
    });
  }

  private async syncMemoryFile(rel: string, projectId: string | null): Promise<number> {
    let content = await this.store.readOptional(rel);
    if (content == null) return 0;
    const assigned = assignMissingIds(content, newId);
    if (assigned.changed) {
      await this.store.write(rel, assigned.content);
      content = assigned.content;
    }
    const parsed = parseMemoryFile(content);
    const now = nowIso();
    const seen = new Set<string>();
    const upsert = this.db.prepare(`INSERT INTO memories (id, kind, content, scope, project_id, source, status, created_at, updated_at)
      VALUES (@id, @kind, @content, @scope, @project_id, @source, 'active', @now, @now)
      ON CONFLICT(id) DO UPDATE SET
        content = excluded.content, kind = excluded.kind, source = excluded.source, status = 'active',
        updated_at = CASE WHEN memories.content != excluded.content OR memories.kind != excluded.kind THEN excluded.updated_at ELSE memories.updated_at END`);
    const tx = this.db.transaction(() => {
      for (const e of parsed.entries) {
        if (!e.id || seen.has(e.id)) continue;
        seen.add(e.id);
        upsert.run({ id: e.id, kind: kindForSection(e.section), content: e.text, scope: projectId ? 'project' : 'global', project_id: projectId, source: rel, now });
      }
      // Active entries that disappeared from the file were removed by the user.
      const existing = this.db.prepare("SELECT id FROM memories WHERE source = ? AND status = 'active'").all(rel) as Row[];
      const del = this.db.prepare('DELETE FROM memories WHERE id = ?');
      for (const r of existing) if (!seen.has(String(r.id))) del.run(String(r.id));
    });
    tx();
    return seen.size;
  }

  private async indexKnowledge(projectFiles: Map<string, string>): Promise<number> {
    const projectByRel = new Map<string, string>();
    for (const [id, rel] of projectFiles) projectByRel.set(path.posix.dirname(rel), id);
    const files = await this.store.list();
    const indexed = new Map<string, number>();
    for (const r of this.db.prepare('SELECT path, MAX(file_mtime_ms) AS m FROM knowledge_chunks GROUP BY path').all() as Row[]) {
      indexed.set(String(r.path), Number(r.m));
    }
    const present = new Set<string>();
    let total = 0;
    for (const f of files) {
      // AGENTS.md / SOUL.md are always in the system prompt; MEMORY.md is indexed as entries.
      if (f.path === 'AGENTS.md' || f.path === 'SOUL.md' || f.path === GLOBAL_FILE) continue;
      present.add(f.path);
      const full = path.join(this.store.paths.brain, f.path);
      const mtime = Math.round((await fs.stat(full)).mtimeMs);
      if (indexed.get(f.path) === mtime) continue;
      const content = await fs.readFile(full, 'utf8');
      const sourceType = f.category === 'core' ? 'brain' : f.category;
      const projectId = f.category === 'project' ? projectByRel.get(path.posix.dirname(f.path)) ?? null : null;
      const chunks = chunkMarkdown(content, f.path);
      const tx = this.db.transaction(() => {
        this.db.prepare('DELETE FROM knowledge_chunks WHERE path = ?').run(f.path);
        const ins = this.db.prepare('INSERT INTO knowledge_chunks (id, source_type, path, title, content, project_id, file_mtime_ms, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        for (const c of chunks) ins.run(newId(), sourceType, f.path, c.title, c.content, projectId, mtime, nowIso());
      });
      tx();
      total += chunks.length;
    }
    for (const p of indexed.keys()) if (!present.has(p)) this.db.prepare('DELETE FROM knowledge_chunks WHERE path = ?').run(p);
    return total;
  }

  private async writeIndexSummary(): Promise<void> {
    const rows = this.db.prepare('SELECT path, source_type, COUNT(*) AS chunks FROM knowledge_chunks GROUP BY path ORDER BY path').all() as Row[];
    const memories = this.db.prepare("SELECT source, COUNT(*) AS n FROM memories WHERE status='active' GROUP BY source").all() as Row[];
    await atomicWrite(
      path.join(this.store.paths.brain, 'memory-index.json'),
      JSON.stringify(
        {
          note: 'Generated by FRIDAY. Summary of indexed brain files; safe to delete (it is rebuilt).',
          generatedAt: nowIso(),
          memoryFiles: memories.map((m) => ({ path: m.source, entries: m.n })),
          files: rows.map((r) => ({ path: r.path, type: r.source_type, chunks: r.chunks })),
        },
        null,
        2,
      ),
    );
  }

  // ---------------------------------------------------------------- CRUD

  list(opts: { includeSuperseded?: boolean; search?: string; projectId?: string | null } = {}): MemoryEntry[] {
    if (opts.search?.trim()) {
      const match = ftsQuery(opts.search);
      if (!match) return [];
      const rows = this.db
        .prepare(`SELECT m.* FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
          WHERE memories_fts MATCH ? ${opts.includeSuperseded ? '' : "AND m.status != 'superseded'"} ORDER BY bm25(memories_fts) LIMIT 200`)
        .all(match) as Row[];
      return rows.map(toEntry);
    }
    const where = opts.includeSuperseded ? '' : "WHERE status != 'superseded'";
    return (this.db.prepare(`SELECT * FROM memories ${where} ORDER BY status = 'pending_approval' DESC, updated_at DESC LIMIT 1000`).all() as Row[]).map(toEntry);
  }

  get(id: string): MemoryEntry {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new FridayError('not_found', `Memory ${id} not found`);
    return toEntry(row);
  }

  /** Active entries similar to `content` — candidates for a conflict or duplicate. */
  findConflicts(content: string, projectId: string | null, excludeId?: string): MemorySaveResult['conflicts'] {
    const candidates = this.db
      .prepare(`SELECT * FROM memories WHERE status = 'active' AND (project_id IS ? OR project_id IS NULL)`)
      .all(projectId) as Row[];
    return candidates
      .map((r) => toEntry(r))
      .filter((e) => e.id !== excludeId)
      .map((e) => ({ existing: e, similarity: similarity(content, e.content) }))
      .filter((c) => c.similarity >= CONFLICT_THRESHOLD)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 5);
  }

  async save(contentRaw: string, kind: MemoryKind, opts: SaveOptions = {}): Promise<MemorySaveResult> {
    const content = sanitizeEntryText(contentRaw);
    if (!content) throw new FridayError('validation', 'Memory content is empty');
    if (content.length > MAX_MEMORY_CHARS) throw new FridayError('validation', `Memories must be concise (≤ ${MAX_MEMORY_CHARS} characters)`);
    if (redact(content) !== content) {
      throw new FridayError('validation', 'This looks like it contains a secret (API key, token or password). Secrets are never stored in memory.');
    }
    return this.exclusive(async () => {
      const projectId = opts.projectId ?? null;
      const rel = projectId ? await this.projectFile(projectId) : GLOBAL_FILE;
      const section = opts.section ?? (projectId ? PROJECT_SECTION_FOR_KIND[kind] : sectionForKind(kind));
      const conflicts = this.findConflicts(content, projectId, opts.replaces);
      const id = newId();
      const now = nowIso();
      const status: MemoryStatus = opts.pending ? 'pending_approval' : 'active';

      if (!opts.pending) {
        const current = (await this.store.readOptional(rel)) ?? '';
        await this.store.write(rel, insertEntry(current, section, content, id));
      }
      this.db
        .prepare(`INSERT INTO memories (id, kind, content, scope, project_id, source, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, kind, content, projectId ? 'project' : 'global', projectId, rel, status, now, now);
      if (opts.origin) this.addSource(id, 'created_from', opts.origin.type, opts.origin.ref ?? null);

      const superseded: string[] = [];
      if (opts.replaces && !opts.pending) {
        await this.supersedeLocked(opts.replaces, id);
        superseded.push(opts.replaces);
      } else if (opts.replaces && opts.pending) {
        this.db.prepare('UPDATE memories SET superseded_by = ? WHERE id = ?').run(`pending:${opts.replaces}`, id);
      }
      this.logger.info('memory', opts.pending ? 'memory.proposed' : 'memory.saved', `${opts.pending ? 'Proposed' : 'Saved'} ${kind}: ${content.slice(0, 120)}`, {
        id,
        source: rel,
        conflicts: conflicts.map((c) => c.existing.id),
        superseded,
      });
      return { entry: this.get(id), conflicts, superseded };
    });
  }

  /** Approve a pending memory: write it to its file and apply any pending replacement. */
  async approvePending(id: string): Promise<MemoryEntry> {
    return this.exclusive(async () => {
      const entry = this.get(id);
      if (entry.status !== 'pending_approval') return entry;
      const current = (await this.store.readOptional(entry.source)) ?? '';
      const section = entry.projectId ? PROJECT_SECTION_FOR_KIND[entry.kind] : sectionForKind(entry.kind);
      await this.store.write(entry.source, insertEntry(current, section, entry.content, id));
      const pendingReplace = entry.supersededBy?.startsWith('pending:') ? entry.supersededBy.slice(8) : null;
      this.db.prepare("UPDATE memories SET status = 'active', superseded_by = NULL, updated_at = ? WHERE id = ?").run(nowIso(), id);
      if (pendingReplace) await this.supersedeLocked(pendingReplace, id);
      this.logger.info('memory', 'memory.approved', `Approved memory: ${entry.content.slice(0, 120)}`, { id });
      return this.get(id);
    });
  }

  async rejectPending(id: string): Promise<void> {
    this.db.prepare("DELETE FROM memories WHERE id = ? AND status = 'pending_approval'").run(id);
    this.logger.info('memory', 'memory.rejected', 'Rejected proposed memory', { id });
  }

  private async supersedeLocked(oldId: string, newIdValue: string): Promise<void> {
    const old = this.get(oldId);
    if (old.status === 'active') {
      const content = await this.store.readOptional(old.source);
      if (content != null) {
        const res = removeEntry(content, oldId);
        if (res.found) await this.store.write(old.source, res.content);
      }
    }
    this.db.prepare("UPDATE memories SET status = 'superseded', superseded_by = ?, updated_at = ? WHERE id = ?").run(newIdValue, nowIso(), oldId);
    this.addSource(oldId, 'superseded', 'memory', newIdValue);
  }

  async update(id: string, contentRaw: string, kind?: MemoryKind): Promise<MemoryEntry> {
    const content = sanitizeEntryText(contentRaw);
    if (!content) throw new FridayError('validation', 'Memory content is empty');
    if (redact(content) !== content) throw new FridayError('validation', 'Secrets are never stored in memory.');
    return this.exclusive(async () => {
      const entry = this.get(id);
      if (entry.status === 'active') {
        const current = await this.store.readOptional(entry.source);
        if (current == null) throw new FridayError('not_found', `${entry.source} is missing`);
        let next: string;
        if (kind && kind !== entry.kind && !entry.projectId) {
          next = insertEntry(removeEntry(current, id).content, sectionForKind(kind), content, id);
        } else {
          const res = replaceEntry(current, id, content);
          if (!res.found) throw new FridayError('conflict', 'The memory was removed from its file. Re-index memory and try again.');
          next = res.content;
        }
        await this.store.write(entry.source, next);
      }
      this.db.prepare('UPDATE memories SET content = ?, kind = ?, updated_at = ? WHERE id = ?').run(content, kind ?? entry.kind, nowIso(), id);
      this.logger.info('memory', 'memory.updated', `Updated memory: ${content.slice(0, 120)}`, { id });
      return this.get(id);
    });
  }

  async delete(id: string): Promise<void> {
    return this.exclusive(async () => {
      const entry = this.get(id);
      if (entry.status === 'active') {
        const current = await this.store.readOptional(entry.source);
        if (current != null) {
          const res = removeEntry(current, id);
          if (res.found) await this.store.write(entry.source, res.content);
        }
      }
      this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
      this.logger.info('memory', 'memory.deleted', `Deleted memory: ${entry.content.slice(0, 120)}`, { id });
    });
  }

  addSource(memoryId: string, relation: 'created_from' | 'used_by' | 'superseded', sourceType: string, ref: string | null): void {
    this.db.prepare('INSERT INTO memory_sources (id, memory_id, relation, source_type, source_ref, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(newId(), memoryId, relation, sourceType, ref, nowIso());
  }

  markUsed(ids: string[], messageId: string | null): void {
    if (!ids.length) return;
    const tx = this.db.transaction(() => {
      const upd = this.db.prepare('UPDATE memories SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?');
      for (const id of ids) {
        upd.run(nowIso(), id);
        this.addSource(id, 'used_by', 'message', messageId);
      }
    });
    tx();
  }

  count(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM memories WHERE status = 'active'").get() as { n: number }).n;
  }

  private async projectFile(projectId: string): Promise<string> {
    const files = await this.store.projectKnowledgeFiles();
    const rel = files.get(projectId);
    if (!rel) throw new FridayError('not_found', 'Project knowledge directory not found. Re-index the project.');
    return rel;
  }

  // ---------------------------------------------------------------- retrieval

  /**
   * Retrieval pipeline: FTS over memories and the knowledge index, ranked per source,
   * merged, and trimmed to a token budget. Stable preferences are always included.
   * The Retriever interface lets an embeddings-based implementation replace this later.
   */
  retrieve(query: string, opts: { projectId?: string | null; limit: number; tokenBudget: number; allProjects?: boolean }): RetrievedContext {
    const projectId = opts.projectId ?? null;
    const all = opts.allProjects ? 1 : 0;
    const preferences = (this.db
      .prepare("SELECT * FROM memories WHERE status = 'active' AND kind IN ('preference','convention') AND (project_id IS NULL OR project_id IS ?) ORDER BY updated_at DESC LIMIT 15")
      .all(projectId) as Row[]).map(toEntry);
    const prefIds = new Set(preferences.map((p) => p.id));
    let tokens = preferences.reduce((n, p) => n + estimateTokens(p.content) + 6, 0);

    const hits: KnowledgeHit[] = [];
    const match = ftsQuery(query);
    if (match && opts.limit > 0) {
      const memRows = this.db
        .prepare(`SELECT m.*, bm25(memories_fts) AS score FROM memories_fts JOIN memories m ON m.rowid = memories_fts.rowid
          WHERE memories_fts MATCH ? AND m.status = 'active' AND (m.project_id IS NULL OR m.project_id IS ? OR ? = 1)
          ORDER BY score LIMIT ?`)
        .all(match, projectId, all, opts.limit * 2) as Row[];
      memRows.forEach((r, rank) => {
        if (prefIds.has(String(r.id))) return;
        hits.push({ id: String(r.id), sourceType: 'memory', path: String(r.source), title: `${String(r.kind)} memory`, snippet: String(r.content), score: 1.2 / (rank + 1), refId: String(r.id) });
      });
      const kRows = this.db
        .prepare(`SELECT k.*, bm25(knowledge_fts, 2.0, 1.0) AS score FROM knowledge_fts JOIN knowledge_chunks k ON k.rowid = knowledge_fts.rowid
          WHERE knowledge_fts MATCH ? AND (k.project_id IS NULL OR k.project_id IS ? OR ? = 1)
          ORDER BY score LIMIT ?`)
        .all(match, projectId, all, opts.limit * 2) as Row[];
      kRows.forEach((r, rank) => {
        const boost = r.project_id && r.project_id === projectId ? 1.3 : 1;
        hits.push({ id: String(r.id), sourceType: r.source_type as KnowledgeHit['sourceType'], path: String(r.path), title: String(r.title), snippet: String(r.content), score: boost / (rank + 1), refId: null });
      });
    }
    hits.sort((a, b) => b.score - a.score);
    const selected: KnowledgeHit[] = [];
    for (const h of hits) {
      if (selected.length >= opts.limit) break;
      const cost = estimateTokens(h.snippet) + 12;
      if (tokens + cost > opts.tokenBudget) continue;
      tokens += cost;
      selected.push(h);
    }
    return { preferences, hits: selected, tokens };
  }

  /** Search for the Memory screen and the memory_search tool. */
  search(query: string, limit = 20): KnowledgeHit[] {
    const { hits } = this.retrieve(query, { limit, tokenBudget: 1_000_000, allProjects: true });
    return hits;
  }
}
