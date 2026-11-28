import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SkillDetail, SkillSummary } from '@shared/types';
import type { Db } from '../db/database';
import { FridayError } from '../core/errors';
import type { Logger } from '../core/logger';
import { atomicWrite, newId, nowIso, sha256, writeIfMissing } from '../core/util';
import { similarity } from '../brain/memoryFile';
import { BUILTIN_SKILLS, RETIRED_BUILTIN_SKILLS } from './builtinSkills';

/** Permissions that make a user-authored skill require review before it is enabled. */
const ELEVATED = new Set(['terminal', 'deps', 'network', 'git.write', 'memory.core']);

export interface ParsedSkill {
  meta: Record<string, string | string[]>;
  body: string;
}

export function parseSkill(content: string): ParsedSkill {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!m) return { meta: {}, body: content };
  const meta: Record<string, string | string[]> = {};
  let currentList: string | null = null;
  for (const raw of m[1]!.split(/\r?\n/)) {
    const listItem = /^\s+-\s+(.*)$/.exec(raw);
    if (listItem && currentList) {
      (meta[currentList] as string[]).push(listItem[1]!.trim());
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(raw);
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const value = kv[2]!.trim();
    if (value === '') {
      meta[key] = [];
      currentList = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      meta[key] = value.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
      currentList = null;
    } else {
      meta[key] = value;
      currentList = null;
    }
  }
  return { meta, body: m[2]!.trim() };
}

const asList = (v: string | string[] | undefined): string[] => (Array.isArray(v) ? v : v ? [v] : []);
const asText = (v: string | string[] | undefined): string => (Array.isArray(v) ? v.join(', ') : (v ?? ''));

type Row = Record<string, unknown>;

/**
 * Skills are Markdown workflows in brain/skills/<id>/SKILL.md. They are instructions,
 * not trusted code: a user-authored skill that requests elevated permissions or ships
 * extra (executable) files stays disabled until the user reviews and enables it, and
 * any later change to its content requires review again.
 */
export class SkillService {
  constructor(
    private readonly db: Db,
    private readonly skillsDir: string,
    private readonly logger: Logger,
  ) {}

  async installBuiltins(): Promise<void> {
    await fs.mkdir(this.skillsDir, { recursive: true });
    await this.removeRetired();
    for (const s of BUILTIN_SKILLS) {
      const file = path.join(this.skillsDir, s.id, 'SKILL.md');
      await writeIfMissing(file, s.content);
      this.db
        .prepare(`INSERT INTO skills (id, name, path, enabled, built_in, content_hash, approved_hash, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET built_in = 1`)
        .run(s.id, parseSkill(s.content).meta.name ?? s.id, file, sha256(s.content), sha256(s.content), nowIso());
    }
    await this.sync();
  }

  /** Delete retired built-in skills the user never edited (only the SKILL.md we installed). */
  private async removeRetired(): Promise<void> {
    for (const id of RETIRED_BUILTIN_SKILLS) {
      const row = this.db.prepare('SELECT built_in, approved_hash FROM skills WHERE id = ?').get(id) as Row | undefined;
      const dir = path.join(this.skillsDir, id);
      const content = await fs.readFile(path.join(dir, 'SKILL.md'), 'utf8').catch(() => null);
      if (content === null) {
        this.db.prepare('DELETE FROM skills WHERE id = ?').run(id);
        continue;
      }
      const files = await fs.readdir(dir).catch(() => [] as string[]);
      const untouched = row && Number(row.built_in) === 1 && row.approved_hash === sha256(content) && files.length === 1;
      if (untouched) {
        await fs.rm(dir, { recursive: true, force: true });
        this.db.prepare('DELETE FROM skills WHERE id = ?').run(id);
        this.logger.info('system', 'skill.retired', `Removed the retired built-in skill "${id}"`);
      } else if (row) {
        // Edited by the user: keep it, but as their own skill.
        this.db.prepare('UPDATE skills SET built_in = 0 WHERE id = ?').run(id);
      }
    }
  }

  /** Reconcile the skills table with the files on disk. */
  async sync(): Promise<void> {
    let dirs: string[];
    try {
      dirs = (await fs.readdir(this.skillsDir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch {
      return;
    }
    const seen = new Set<string>();
    for (const id of dirs) {
      if (!/^[a-z0-9-]+$/.test(id)) continue;
      const file = path.join(this.skillsDir, id, 'SKILL.md');
      let content: string;
      try {
        content = await fs.readFile(file, 'utf8');
      } catch {
        continue;
      }
      seen.add(id);
      const hash = sha256(content);
      const parsed = parseSkill(content);
      const row = this.db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Row | undefined;
      if (!row) {
        const review = await this.needsReview(id, parsed);
        this.db
          .prepare('INSERT INTO skills (id, name, path, enabled, built_in, content_hash, approved_hash, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)')
          .run(id, asText(parsed.meta.name) || id, file, review ? 0 : 1, hash, review ? null : hash, nowIso());
        if (review) this.logger.info('system', 'skill.review_required', `New skill "${id}" requires review before it can be enabled`);
      } else if (row.content_hash !== hash) {
        const review = (await this.needsReview(id, parsed)) && row.approved_hash !== hash;
        this.db.prepare('UPDATE skills SET name = ?, content_hash = ?, enabled = CASE WHEN ? THEN 0 ELSE enabled END, updated_at = ? WHERE id = ?').run(asText(parsed.meta.name) || id, hash, review ? 1 : 0, nowIso(), id);
        if (review) this.logger.warn('system', 'skill.changed', `Skill "${id}" changed and was disabled pending review`);
      }
    }
    for (const r of this.db.prepare('SELECT id FROM skills').all() as Row[]) {
      if (!seen.has(String(r.id))) this.db.prepare('DELETE FROM skills WHERE id = ?').run(String(r.id));
    }
  }

  private async needsReview(id: string, parsed: ParsedSkill): Promise<boolean> {
    if (asList(parsed.meta.permissions).some((p) => ELEVATED.has(p))) return true;
    const files = await fs.readdir(path.join(this.skillsDir, id));
    return files.some((f) => f !== 'SKILL.md' && !f.endsWith('.md'));
  }

  private async toSummary(r: Row): Promise<SkillSummary & { body: string }> {
    const content = await fs.readFile(String(r.path), 'utf8').catch(() => '');
    const parsed = parseSkill(content);
    const reviewed = r.approved_hash != null && r.approved_hash === r.content_hash;
    return {
      id: String(r.id),
      name: asText(parsed.meta.name) || String(r.id),
      description: asText(parsed.meta.description),
      whenToUse: asText(parsed.meta.when_to_use),
      tools: asList(parsed.meta.tools),
      permissions: asList(parsed.meta.permissions),
      enabled: Number(r.enabled) === 1,
      builtIn: Number(r.built_in) === 1,
      requiresReview: !reviewed && (await this.needsReview(String(r.id), parsed)),
      path: String(r.path),
      updatedAt: String(r.updated_at),
      lastRunAt: r.last_run_at == null ? null : String(r.last_run_at),
      runCount: Number(r.run_count),
      failureCount: Number(r.failure_count),
      body: content,
    };
  }

  async list(search = ''): Promise<SkillSummary[]> {
    const rows = this.db.prepare('SELECT * FROM skills ORDER BY built_in DESC, name').all() as Row[];
    const all = await Promise.all(rows.map((r) => this.toSummary(r)));
    const q = search.trim().toLowerCase();
    const filtered = q
      ? all
          .map((s) => ({ s, score: similarity(q, `${s.name} ${s.description} ${s.whenToUse}`) + (`${s.name} ${s.description}`.toLowerCase().includes(q) ? 1 : 0) }))
          .filter((x) => x.score > 0.05)
          .sort((a, b) => b.score - a.score)
          .map((x) => x.s)
      : all;
    return filtered.map(({ body: _body, ...s }) => s);
  }

  /** Skills relevant to a request, for the context builder. */
  async match(request: string, limit = 2): Promise<SkillSummary[]> {
    const all = (await this.list()).filter((s) => s.enabled);
    return all
      .map((s) => ({ s, score: similarity(request, `${s.name} ${s.description} ${s.whenToUse}`) }))
      .filter((x) => x.score >= 0.08)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.s);
  }

  /** Enabled skill ids (synchronous: used to recognise /skill-id commands as a message is sent). */
  enabledIds(): Map<string, string> {
    return new Map((this.db.prepare('SELECT id, name FROM skills WHERE enabled = 1').all() as Row[]).map((r) => [String(r.id), String(r.name)]));
  }

  async get(id: string): Promise<SkillDetail> {
    const row = this.db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new FridayError('not_found', `Skill ${id} not found`);
    const s = await this.toSummary(row);
    return { ...s, body: parseSkill(s.body).body ? s.body : s.body };
  }

  /** Create or update a skill from the Skills screen (a user action, so it counts as reviewed). */
  async save(id: string | undefined, content: string): Promise<SkillDetail> {
    const parsed = parseSkill(content);
    const name = asText(parsed.meta.name);
    if (!name) throw new FridayError('validation', 'SKILL.md must start with frontmatter containing at least "name:" and "description:"');
    const skillId = id ?? name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    if (!/^[a-z0-9-]+$/.test(skillId)) throw new FridayError('validation', 'Invalid skill id');
    const file = path.join(this.skillsDir, skillId, 'SKILL.md');
    await atomicWrite(file, content);
    const hash = sha256(content);
    this.db
      .prepare(`INSERT INTO skills (id, name, path, enabled, built_in, content_hash, approved_hash, updated_at) VALUES (?, ?, ?, 1, 0, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, content_hash = excluded.content_hash, approved_hash = excluded.approved_hash, updated_at = excluded.updated_at`)
      .run(skillId, name, file, hash, hash, nowIso());
    this.logger.info('system', 'skill.saved', `Saved skill ${skillId}`);
    return this.get(skillId);
  }

  /**
   * Save a skill proposed by FRIDAY (after the user approved the save). Like a skill dropped into the
   * folder, one that requests elevated permissions stays disabled until the user reviews it.
   */
  async saveProposed(id: string, content: string): Promise<SkillSummary> {
    const parsed = parseSkill(content);
    if (!asText(parsed.meta.name) || !asText(parsed.meta.description)) throw new FridayError('validation', 'The skill needs frontmatter with at least name: and description:');
    if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(id)) throw new FridayError('validation', 'Skill ids use lowercase letters, digits and hyphens');
    const file = path.join(this.skillsDir, id, 'SKILL.md');
    await atomicWrite(file, content);
    const hash = sha256(content);
    const review = await this.needsReview(id, parsed);
    this.db
      .prepare(`INSERT INTO skills (id, name, path, enabled, built_in, content_hash, approved_hash, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, enabled = excluded.enabled, content_hash = excluded.content_hash, approved_hash = excluded.approved_hash, updated_at = excluded.updated_at`)
      .run(id, asText(parsed.meta.name), file, review ? 0 : 1, hash, review ? null : hash, nowIso());
    this.logger.info('system', review ? 'skill.review_required' : 'skill.saved', review ? `Saved skill "${id}"; it needs review in Skills before it can run` : `Saved skill ${id}`);
    const { body: _b, ...summary } = await this.toSummary(this.db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Row);
    return summary;
  }

  async setEnabled(id: string, enabled: boolean): Promise<SkillSummary> {
    const row = this.db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new FridayError('not_found', `Skill ${id} not found`);
    // Enabling from the UI is the user's review: approve the current content hash.
    this.db.prepare('UPDATE skills SET enabled = ?, approved_hash = CASE WHEN ? THEN content_hash ELSE approved_hash END, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, enabled ? 1 : 0, nowIso(), id);
    this.logger.info('approval', enabled ? 'skill.enabled' : 'skill.disabled', `${enabled ? 'Enabled' : 'Disabled'} skill ${id}`);
    const { body: _b, ...summary } = await this.toSummary(this.db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Row);
    return summary;
  }

  recordRun(id: string, taskId: string | null, status: 'loaded' | 'succeeded' | 'failed', detail: string | null): void {
    this.db.prepare('INSERT INTO skill_runs (id, skill_id, task_id, status, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(newId(), id, taskId, status, detail, nowIso());
    this.db.prepare(`UPDATE skills SET last_run_at = ?, run_count = run_count + CASE WHEN ? = 'loaded' THEN 1 ELSE 0 END, failure_count = failure_count + CASE WHEN ? = 'failed' THEN 1 ELSE 0 END WHERE id = ?`).run(nowIso(), status, status, id);
  }

  /** Close out skill runs for a finished task. */
  recordTaskOutcome(taskId: string, ok: boolean): void {
    const runs = this.db.prepare("SELECT DISTINCT skill_id FROM skill_runs WHERE task_id = ? AND status = 'loaded'").all(taskId) as Row[];
    for (const r of runs) this.recordRun(String(r.skill_id), taskId, ok ? 'succeeded' : 'failed', null);
  }
}
