import type { Db } from '../db/database';
import type {
  EntityStatus,
  EntityType,
  GraphSlice,
  KgEdge,
  KgEntity,
  KgVersion,
  KnowledgeCategory,
  Provenance,
  RelationType,
  ReviewFlag,
  SourceRef,
} from '@shared/knowledge';
import { newId, nowIso } from '../core/util';

export interface EntityInput {
  type: EntityType;
  key: string;
  name: string;
  summary?: string;
  projectId?: string | null;
  category?: KnowledgeCategory | null;
  props?: Record<string, unknown>;
  sources?: SourceRef[];
  confidence: number;
  provenance: Provenance;
  observedAt?: string;
}

export interface EdgeInput {
  type: RelationType;
  fromId: string;
  toId: string;
  projectId?: string | null;
  confidence: number;
  provenance: Provenance;
  sources?: SourceRef[];
}

export interface EntityFilter {
  types?: EntityType[];
  categories?: KnowledgeCategory[];
  projectId?: string | null;
  /** Include global records (no project) along with the project's. */
  includeGlobal?: boolean;
  since?: string;
  until?: string;
  statuses?: EntityStatus[];
  flagged?: ReviewFlag;
  limit?: number;
  offset?: number;
}

/**
 * Storage for the knowledge graph. FRIDAY's services only use this interface, so the SQLite
 * implementation below can later be swapped (e.g. for a dedicated graph database).
 */
export interface GraphStore {
  upsertEntity(e: EntityInput): KgEntity;
  getEntity(id: string): KgEntity | null;
  findByKey(type: EntityType, key: string): KgEntity | null;
  listEntities(f: EntityFilter): KgEntity[];
  countEntities(f: EntityFilter): number;
  /** Full-text match on name and summary (FTS5 syntax already escaped by the caller). */
  searchEntities(match: string, f: EntityFilter): Array<{ entity: KgEntity; rank: number }>;
  updateEntity(id: string, patch: Partial<Pick<KgEntity, 'name' | 'summary' | 'category' | 'confidence' | 'props' | 'status' | 'flags' | 'sources' | 'provenance'>>): KgEntity;
  upsertEdge(e: EdgeInput): KgEdge;
  edgesOf(entityId: string, limit?: number): KgEdge[];
  neighbors(entityId: string, opts?: { limit?: number; types?: RelationType[] }): GraphSlice;
  deleteEdgesOfType(type: RelationType, fromId: string): void;
  addVersion(v: Omit<KgVersion, 'id' | 'createdAt'>): KgVersion;
  versions(entityId: string): KgVersion[];
  stats(): { entities: Record<string, number>; edges: number; knowledge: Record<string, number>; flags: Record<string, number> };
}

type Row = Record<string, unknown>;
const json = <T>(v: unknown, fallback: T): T => {
  try {
    return v == null ? fallback : (JSON.parse(String(v)) as T);
  } catch {
    return fallback;
  }
};

const toEntity = (r: Row): KgEntity => ({
  id: String(r.id),
  type: r.type as EntityType,
  key: String(r.key),
  name: String(r.name),
  summary: String(r.summary ?? ''),
  projectId: r.project_id == null ? null : String(r.project_id),
  category: (r.category as KnowledgeCategory | null) ?? null,
  props: json(r.props, {}),
  sources: json(r.sources, []),
  confidence: Number(r.confidence),
  provenance: r.provenance as Provenance,
  status: r.status as EntityStatus,
  flags: json(r.flags, []),
  observedAt: String(r.observed_at),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

const toEdge = (r: Row): KgEdge => ({
  id: String(r.id),
  type: r.type as RelationType,
  fromId: String(r.from_id),
  toId: String(r.to_id),
  projectId: r.project_id == null ? null : String(r.project_id),
  confidence: Number(r.confidence),
  provenance: r.provenance as Provenance,
  sources: json(r.sources, []),
  createdAt: String(r.created_at),
});

/** Merge source lists without duplicates (by type + ref), newest last, bounded. */
export function mergeSources(a: SourceRef[], b: SourceRef[], max = 25): SourceRef[] {
  const out = [...a];
  for (const s of b) if (!out.some((x) => x.type === s.type && x.ref === s.ref)) out.push(s);
  return out.slice(-max);
}

/** Provenance ranking: a user correction outranks everything; derived facts outrank guesses. */
const PROVENANCE_RANK: Record<Provenance, number> = { user: 5, derived: 4, agent: 3, extracted: 2, inferred: 1 };

export class SqliteGraphStore implements GraphStore {
  constructor(private readonly db: Db) {}

  private where(f: EntityFilter): { sql: string; args: unknown[] } {
    const parts: string[] = [];
    const args: unknown[] = [];
    const statuses = f.statuses ?? ['active'];
    parts.push(`e.status IN (${statuses.map(() => '?').join(',')})`);
    args.push(...statuses);
    if (f.types?.length) {
      parts.push(`e.type IN (${f.types.map(() => '?').join(',')})`);
      args.push(...f.types);
    }
    if (f.categories?.length) {
      parts.push(`e.category IN (${f.categories.map(() => '?').join(',')})`);
      args.push(...f.categories);
    }
    if (f.projectId !== undefined) {
      if (f.projectId === null) parts.push('e.project_id IS NULL');
      else {
        parts.push(f.includeGlobal ? '(e.project_id = ? OR e.project_id IS NULL)' : 'e.project_id = ?');
        args.push(f.projectId);
      }
    }
    if (f.since) {
      parts.push('e.observed_at >= ?');
      args.push(f.since);
    }
    if (f.until) {
      parts.push('e.observed_at < ?');
      args.push(f.until);
    }
    if (f.flagged) {
      parts.push('e.flags LIKE ?');
      args.push(`%"${f.flagged}"%`);
    }
    return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', args };
  }

  upsertEntity(e: EntityInput): KgEntity {
    const now = nowIso();
    const existing = this.findByKey(e.type, e.key);
    if (!existing) {
      const id = newId();
      this.db
        .prepare(
          `INSERT INTO kg_entities (id, type, key, name, summary, project_id, category, props, sources, confidence, provenance, status, flags, observed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', '[]', ?, ?, ?)`,
        )
        .run(id, e.type, e.key, e.name, e.summary ?? '', e.projectId ?? null, e.category ?? null, JSON.stringify(e.props ?? {}), JSON.stringify(e.sources ?? []), clamp(e.confidence), e.provenance, e.observedAt ?? now, now, now);
      return this.getEntity(id)!;
    }
    // Never let an automatic pass overwrite a user's correction or revive a deleted record.
    if (existing.provenance === 'user' && e.provenance !== 'user') {
      this.db.prepare('UPDATE kg_entities SET sources = ? WHERE id = ?').run(JSON.stringify(mergeSources(existing.sources, e.sources ?? [])), existing.id);
      return this.getEntity(existing.id)!;
    }
    if (existing.status === 'deleted') return existing;
    const stronger = PROVENANCE_RANK[e.provenance] >= PROVENANCE_RANK[existing.provenance];
    this.db
      .prepare(
        `UPDATE kg_entities SET name = ?, summary = ?, project_id = ?, category = ?, props = ?, sources = ?, confidence = ?, provenance = ?, observed_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        stronger ? e.name : existing.name,
        stronger ? (e.summary ?? existing.summary) : existing.summary,
        e.projectId !== undefined ? e.projectId : existing.projectId,
        e.category !== undefined ? e.category : existing.category,
        JSON.stringify({ ...existing.props, ...(e.props ?? {}) }),
        JSON.stringify(mergeSources(existing.sources, e.sources ?? [])),
        Math.max(existing.confidence, clamp(e.confidence)),
        stronger ? e.provenance : existing.provenance,
        e.observedAt ?? existing.observedAt,
        now,
        existing.id,
      );
    return this.getEntity(existing.id)!;
  }

  getEntity(id: string): KgEntity | null {
    const r = this.db.prepare('SELECT * FROM kg_entities WHERE id = ?').get(id) as Row | undefined;
    return r ? toEntity(r) : null;
  }

  findByKey(type: EntityType, key: string): KgEntity | null {
    const r = this.db.prepare('SELECT * FROM kg_entities WHERE type = ? AND key = ?').get(type, key) as Row | undefined;
    return r ? toEntity(r) : null;
  }

  listEntities(f: EntityFilter): KgEntity[] {
    const w = this.where(f);
    return (this.db.prepare(`SELECT e.* FROM kg_entities e ${w.sql} ORDER BY e.observed_at DESC LIMIT ? OFFSET ?`).all(...w.args, f.limit ?? 100, f.offset ?? 0) as Row[]).map(toEntity);
  }

  countEntities(f: EntityFilter): number {
    const w = this.where(f);
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM kg_entities e ${w.sql}`).get(...w.args) as { n: number }).n;
  }

  searchEntities(match: string, f: EntityFilter): Array<{ entity: KgEntity; rank: number }> {
    const w = this.where(f);
    const rows = this.db
      .prepare(`SELECT e.*, bm25(kg_fts, 3.0, 1.0) AS score FROM kg_fts JOIN kg_entities e ON e.rowid = kg_fts.rowid ${w.sql ? `${w.sql} AND` : 'WHERE'} kg_fts MATCH ? ORDER BY score LIMIT ?`)
      .all(...w.args, match, f.limit ?? 50) as Row[];
    return rows.map((r, rank) => ({ entity: toEntity(r), rank }));
  }

  updateEntity(id: string, patch: Partial<Pick<KgEntity, 'name' | 'summary' | 'category' | 'confidence' | 'props' | 'status' | 'flags' | 'sources' | 'provenance'>>): KgEntity {
    const cur = this.getEntity(id);
    if (!cur) throw new Error('Entity not found');
    const next = { ...cur, ...patch };
    this.db
      .prepare('UPDATE kg_entities SET name = ?, summary = ?, category = ?, confidence = ?, props = ?, status = ?, flags = ?, sources = ?, provenance = ?, updated_at = ? WHERE id = ?')
      .run(next.name, next.summary, next.category, clamp(next.confidence), JSON.stringify(next.props), next.status, JSON.stringify([...new Set(next.flags)]), JSON.stringify(next.sources), next.provenance, nowIso(), id);
    return this.getEntity(id)!;
  }

  upsertEdge(e: EdgeInput): KgEdge {
    const existing = this.db.prepare('SELECT * FROM kg_edges WHERE type = ? AND from_id = ? AND to_id = ?').get(e.type, e.fromId, e.toId) as Row | undefined;
    if (existing) {
      const cur = toEdge(existing);
      this.db.prepare('UPDATE kg_edges SET confidence = ?, sources = ? WHERE id = ?').run(Math.max(cur.confidence, clamp(e.confidence)), JSON.stringify(mergeSources(cur.sources, e.sources ?? [])), cur.id);
      return { ...cur, confidence: Math.max(cur.confidence, clamp(e.confidence)) };
    }
    const id = newId();
    this.db
      .prepare('INSERT INTO kg_edges (id, type, from_id, to_id, project_id, confidence, provenance, sources, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, e.type, e.fromId, e.toId, e.projectId ?? null, clamp(e.confidence), e.provenance, JSON.stringify(e.sources ?? []), nowIso());
    return toEdge(this.db.prepare('SELECT * FROM kg_edges WHERE id = ?').get(id) as Row);
  }

  edgesOf(entityId: string, limit = 500): KgEdge[] {
    return (this.db.prepare('SELECT * FROM kg_edges WHERE from_id = ? OR to_id = ? ORDER BY created_at DESC LIMIT ?').all(entityId, entityId, limit) as Row[]).map(toEdge);
  }

  neighbors(entityId: string, opts: { limit?: number; types?: RelationType[] } = {}): GraphSlice {
    const limit = opts.limit ?? 60;
    const typeSql = opts.types?.length ? ` AND k.type IN (${opts.types.map(() => '?').join(',')})` : '';
    const edges = (
      this.db
        .prepare(
          `SELECT k.* FROM kg_edges k JOIN kg_entities o ON o.id = CASE WHEN k.from_id = ? THEN k.to_id ELSE k.from_id END
           WHERE (k.from_id = ? OR k.to_id = ?) AND o.status = 'active'${typeSql} ORDER BY k.confidence DESC, k.created_at DESC LIMIT ?`,
        )
        .all(entityId, entityId, entityId, ...(opts.types ?? []), limit + 1) as Row[]
    ).map(toEdge);
    const truncated = edges.length > limit;
    const kept = edges.slice(0, limit);
    const ids = [...new Set([entityId, ...kept.flatMap((e) => [e.fromId, e.toId])])];
    const nodes = ids.map((id) => this.getEntity(id)).filter((x): x is KgEntity => !!x);
    return { nodes, edges: kept, truncated };
  }

  deleteEdgesOfType(type: RelationType, fromId: string): void {
    this.db.prepare('DELETE FROM kg_edges WHERE type = ? AND from_id = ?').run(type, fromId);
  }

  addVersion(v: Omit<KgVersion, 'id' | 'createdAt'>): KgVersion {
    const out: KgVersion = { ...v, id: newId(), createdAt: nowIso() };
    this.db.prepare('INSERT INTO kg_versions (id, entity_id, snapshot, reason, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(out.id, out.entityId, JSON.stringify(out.snapshot), out.reason, out.actor, out.createdAt);
    return out;
  }

  versions(entityId: string): KgVersion[] {
    return (this.db.prepare('SELECT * FROM kg_versions WHERE entity_id = ? ORDER BY created_at DESC, rowid DESC').all(entityId) as Row[]).map((r) => ({
      id: String(r.id),
      entityId: String(r.entity_id),
      snapshot: json(r.snapshot, {} as KgEntity),
      reason: r.reason as KgVersion['reason'],
      actor: r.actor as KgVersion['actor'],
      createdAt: String(r.created_at),
    }));
  }

  stats() {
    const entities: Record<string, number> = {};
    for (const r of this.db.prepare("SELECT type, COUNT(*) AS n FROM kg_entities WHERE status = 'active' GROUP BY type").all() as Row[]) entities[String(r.type)] = Number(r.n);
    const knowledge: Record<string, number> = {};
    for (const r of this.db.prepare("SELECT category, COUNT(*) AS n FROM kg_entities WHERE status = 'active' AND type = 'knowledge' GROUP BY category").all() as Row[]) knowledge[String(r.category)] = Number(r.n);
    const flags: Record<string, number> = { duplicate: 0, conflict: 0, outdated: 0, undocumented: 0 };
    for (const r of this.db.prepare("SELECT flags FROM kg_entities WHERE status = 'active' AND flags != '[]'").all() as Row[]) for (const f of json<string[]>(r.flags, [])) flags[f] = (flags[f] ?? 0) + 1;
    const edges = (this.db.prepare('SELECT COUNT(*) AS n FROM kg_edges').get() as { n: number }).n;
    return { entities, edges, knowledge, flags };
  }
}

const clamp = (n: number) => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));
