import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Project } from '@shared/types';
import type { IndexReport, SourceRef } from '@shared/knowledge';
import type { Db } from '../db/database';
import type { FridayApp } from '../services/app';
import { redact } from '../core/redact';
import { truncate } from '../core/util';
import { runProcess } from '../tools/processRunner';
import { isSensitiveName } from '../security/pathGuard';
import type { GraphStore } from './graphStore';

// Deterministic knowledge-graph indexing from FRIDAY's own records. Every entity and edge here is
// "derived" (straight from a record, confidence 1) or "inferred" (a pattern-based guess, lower
// confidence). Nothing is invented; no model is called.

const MAX_FILES_PER_PROJECT = 5_000;
const MAX_PARSED_FILES = 3_000;
const MAX_PARSE_BYTES = 200_000;
const MAX_SYMBOLS_PER_FILE = 60;
const COMMITS_PER_REPO = 300;
const MAX_TASKS = 3_000;
const MAX_CONVERSATIONS = 3_000;

type Row = Record<string, unknown>;
const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.dart', '.py', '.kt', '.kts', '.java', '.swift', '.m', '.go', '.rs', '.rb', '.php', '.vue', '.svelte', '.cs', '.c', '.cpp', '.h']);
const JS_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

/** "fix: crash on empty password" → a bug the commit fixed (a guess: confidence 0.6). */
export const BUGFIX_RE = /\b(fix(e[sd])?|bug(fix)?|crash(es|ed)?|hotfix|regression|resolve[sd]?\s+#?\d+)\b/i;

export interface SymbolDef {
  name: string;
  kind: 'function' | 'class';
  line: number;
}

const SYMBOL_RULES: Array<{ exts: string[]; re: RegExp; kind: 'function' | 'class' }> = [
  { exts: JS_EXT, re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, kind: 'function' },
  { exts: JS_EXT, re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { exts: JS_EXT, re: /^\s*export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, kind: 'function' },
  { exts: ['.kt', '.kts'], re: /^\s*(?:(?:private|internal|public|protected|override|suspend|inline|open|abstract)\s+)*fun\s+(?:<[^>]+>\s*)?(?:[\w.]+\.)?(\w+)\s*\(/, kind: 'function' },
  { exts: ['.kt', '.kts'], re: /^\s*(?:(?:private|internal|public|data|sealed|abstract|open|enum|inner)\s+)*(?:class|object|interface)\s+(\w+)/, kind: 'class' },
  { exts: ['.java'], re: /^\s*(?:(?:public|private|protected|abstract|final|static)\s+)*(?:class|interface|enum|record)\s+(\w+)/, kind: 'class' },
  { exts: ['.swift'], re: /^\s*(?:(?:public|private|internal|fileprivate|open|static|final|override|@\w+)\s+)*func\s+(\w+)/, kind: 'function' },
  { exts: ['.swift'], re: /^\s*(?:(?:public|private|internal|fileprivate|open|final)\s+)*(?:class|struct|enum|protocol|actor)\s+(\w+)/, kind: 'class' },
  { exts: ['.dart'], re: /^\s*(?:abstract\s+)?(?:class|mixin|enum|extension)\s+(\w+)/, kind: 'class' },
  { exts: ['.py'], re: /^def\s+(\w+)\s*\(/, kind: 'function' },
  { exts: ['.py'], re: /^class\s+(\w+)/, kind: 'class' },
  { exts: ['.go'], re: /^func\s+(?:\([^)]*\)\s*)?(\w+)\s*\(/, kind: 'function' },
  { exts: ['.go'], re: /^type\s+(\w+)\s+(?:struct|interface)/, kind: 'class' },
];

/** Top-level functions and classes declared in a source file (regex-based, not a parser). */
export function extractSymbols(fileName: string, text: string): SymbolDef[] {
  const ext = path.extname(fileName).toLowerCase();
  const rules = SYMBOL_RULES.filter((r) => r.exts.includes(ext));
  if (!rules.length) return [];
  const out: SymbolDef[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && out.length < MAX_SYMBOLS_PER_FILE; i++) {
    for (const r of rules) {
      const m = r.re.exec(lines[i]!);
      if (m && !out.some((s) => s.name === m[1] && s.kind === r.kind)) {
        out.push({ name: m[1]!, kind: r.kind, line: i + 1 });
        break;
      }
    }
  }
  return out;
}

/** Project-relative paths a file imports (relative imports, and package:<name>/ for Dart). */
export function extractImports(relPath: string, text: string, files: Set<string>, dartPackage?: string): string[] {
  const ext = path.extname(relPath).toLowerCase();
  const dir = path.posix.dirname(relPath);
  const out = new Set<string>();
  const resolve = (spec: string, candidates: string[]) => {
    const base = path.posix.normalize(path.posix.join(dir, spec));
    for (const c of candidates) if (files.has(base + c)) return void out.add(base + c);
  };
  if (JS_EXT.includes(ext) || ext === '.vue' || ext === '.svelte') {
    const re = /(?:import\s[^'"]*?from\s*|import\s*\(\s*|require\s*\(\s*|export\s[^'"]*?from\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
    for (const m of text.matchAll(re)) resolve(m[1]!.replace(/\.js$/, ''), ['', ...JS_EXT, ...JS_EXT.map((e) => `/index${e}`), '.js', '.vue', '.svelte']);
  } else if (ext === '.dart') {
    for (const m of text.matchAll(/^\s*(?:import|export|part)\s+['"]([^'"]+)['"]/gm)) {
      const spec = m[1]!;
      if (spec.startsWith('package:')) {
        if (dartPackage && spec.startsWith(`package:${dartPackage}/`)) {
          const inLib = `lib/${spec.slice(`package:${dartPackage}/`.length)}`;
          if (files.has(inLib)) out.add(inLib);
          else for (const f of files) if (f.endsWith(`/${inLib}`)) out.add(f);
        }
      } else if (!spec.startsWith('dart:')) resolve(spec, ['']);
    }
  } else if (ext === '.py') {
    for (const m of text.matchAll(/^\s*from\s+(\.+)([\w.]*)\s+import/gm)) {
      const up = m[1]!.length - 1;
      const parts = m[2] ? m[2].split('.') : [];
      const spec = [...Array(up).fill('..'), ...parts].join('/') || '.';
      resolve(spec, ['.py', '/__init__.py']);
    }
  }
  out.delete(relPath);
  return [...out];
}

export type { IndexReport } from '@shared/knowledge';

/** Index FRIDAY's records into the graph. Idempotent: re-running updates instead of duplicating. */
export class GraphIndexer {
  constructor(
    private readonly app: FridayApp,
    private readonly store: GraphStore,
    private readonly db: Db,
  ) {}

  async run(opts: { signal?: AbortSignal } = {}): Promise<IndexReport> {
    const started = Date.now();
    const r: IndexReport = { projects: 0, files: 0, symbols: 0, imports: 0, commits: 0, tasks: 0, conversations: 0, decisions: 0, findings: 0, tookMs: 0 };
    for (const p of this.app.projects.list()) {
      if (opts.signal?.aborted) break;
      if (p.status !== 'active') continue;
      // Only folders FRIDAY is still allowed to read (a removed authorization stops indexing).
      if (!this.app.pathGuard.isAuthorized(p.path)) continue;
      await this.indexProject(p, r);
      r.projects++;
    }
    this.indexSkills();
    this.indexConversations(r);
    this.indexTasks(r);
    this.indexDecisions(r);
    this.indexFindings(r);
    r.tookMs = Date.now() - started;
    return r;
  }

  private projectEntity(p: Project) {
    return this.store.upsertEntity({
      type: 'project',
      key: p.id,
      name: p.name,
      summary: truncate(`${p.description || ''} ${p.technologies.length ? `(${p.technologies.join(', ')})` : ''}`.trim(), 500),
      projectId: p.id,
      props: { path: p.path, technologies: p.technologies, testCommands: p.testCommands, buildCommands: p.buildCommands },
      sources: [{ type: 'project', ref: p.id, label: p.name }],
      confidence: 1,
      provenance: 'derived',
      observedAt: p.lastActivityAt ?? p.updatedAt,
    });
  }

  private async indexProject(p: Project, r: IndexReport): Promise<void> {
    const project = this.projectEntity(p);
    const rows = (
      this.db.prepare('SELECT rel_path, size, mtime_ms, language FROM project_files WHERE project_id = ? ORDER BY mtime_ms DESC LIMIT ?').all(p.id, MAX_FILES_PER_PROJECT) as Row[]
    ).filter((f) => !isSensitiveName(path.basename(String(f.rel_path))));
    const relSet = new Set(rows.map((f) => String(f.rel_path).split(path.sep).join('/')));
    const fileIds = new Map<string, string>();
    const dartPackage = /^name:\s*(\w+)/m.exec((await fs.readFile(path.join(p.path, 'pubspec.yaml'), 'utf8').catch(() => '')) ?? '')?.[1];

    const tx = this.db.transaction(() => {
      for (const f of rows) {
        const rel = String(f.rel_path).split(path.sep).join('/');
        const abs = path.join(p.path, rel);
        const e = this.store.upsertEntity({
          type: 'file',
          key: abs,
          name: rel,
          projectId: p.id,
          props: { size: Number(f.size), language: f.language ?? null, mtimeMs: Number(f.mtime_ms), path: abs },
          sources: [{ type: 'file', ref: abs }],
          confidence: 1,
          provenance: 'derived',
          observedAt: new Date(Number(f.mtime_ms)).toISOString(),
        });
        fileIds.set(rel, e.id);
        this.store.upsertEdge({ type: 'PROJECT_CONTAINS_FILE', fromId: project.id, toId: e.id, projectId: p.id, confidence: 1, provenance: 'derived' });
      }
    });
    tx();
    r.files += rows.length;

    // Files that left the project are archived (kept for history, hidden from search).
    const stale = this.db.prepare("SELECT id, key FROM kg_entities WHERE type = 'file' AND project_id = ? AND status = 'active' AND provenance = 'derived'").all(p.id) as Row[];
    for (const s of stale) {
      const rel = path.relative(p.path, String(s.key)).split(path.sep).join('/');
      if (!relSet.has(rel)) this.store.updateEntity(String(s.id), { status: 'archived' });
    }

    // Imports and symbols for code files whose content changed since the last pass.
    let parsed = 0;
    for (const f of rows) {
      const rel = String(f.rel_path).split(path.sep).join('/');
      if (!CODE_EXT.has(path.extname(rel).toLowerCase()) || Number(f.size) > MAX_PARSE_BYTES || parsed >= MAX_PARSED_FILES) continue;
      const fid = fileIds.get(rel)!;
      const ent = this.store.getEntity(fid)!;
      if (ent.props.parsedMtimeMs === Number(f.mtime_ms)) continue;
      const text = await fs.readFile(path.join(p.path, rel), 'utf8').catch(() => null);
      if (text === null) continue;
      parsed++;
      const imports = extractImports(rel, text, relSet, dartPackage);
      const symbols = extractSymbols(rel, text);
      this.db.transaction(() => {
        this.store.deleteEdgesOfType('FILE_REFERENCES_FILE', fid);
        for (const target of imports) {
          const tid = fileIds.get(target);
          if (tid) this.store.upsertEdge({ type: 'FILE_REFERENCES_FILE', fromId: fid, toId: tid, projectId: p.id, confidence: 1, provenance: 'derived' });
        }
        this.store.deleteEdgesOfType('FILE_DEFINES_SYMBOL', fid);
        for (const s of symbols) {
          const se = this.store.upsertEntity({
            type: s.kind,
            key: `${path.join(p.path, rel)}#${s.name}`,
            name: s.name,
            summary: `${s.kind} in ${rel}:${s.line}`,
            projectId: p.id,
            props: { file: rel, line: s.line },
            sources: [{ type: 'file', ref: path.join(p.path, rel), label: `${rel}:${s.line}` }],
            confidence: 1,
            provenance: 'derived',
            observedAt: new Date(Number(f.mtime_ms)).toISOString(),
          });
          this.store.upsertEdge({ type: 'FILE_DEFINES_SYMBOL', fromId: fid, toId: se.id, projectId: p.id, confidence: 1, provenance: 'derived' });
        }
        this.store.updateEntity(fid, { props: { ...ent.props, parsedMtimeMs: Number(f.mtime_ms), imports: imports.length, symbols: symbols.length } });
      })();
      r.imports += imports.length;
      r.symbols += symbols.length;
    }

    await this.indexGit(p, project.id, fileIds, r);
  }

  private async indexGit(p: Project, projectEntityId: string, fileIds: Map<string, string>, r: IndexReport): Promise<void> {
    if (!(await fs.stat(path.join(p.path, '.git')).catch(() => null))) return;
    const repo = this.store.upsertEntity({ type: 'repository', key: p.path, name: path.basename(p.path), projectId: p.id, props: { path: p.path }, sources: [{ type: 'project', ref: p.id }], confidence: 1, provenance: 'derived' });
    this.store.upsertEdge({ type: 'PROJECT_HAS_REPOSITORY', fromId: projectEntityId, toId: repo.id, projectId: p.id, confidence: 1, provenance: 'derived' });
    // Record separator, then header fields (body last, ended by \x1d), then the name-status lines.
    const res = await runProcess('git', ['log', `-n${COMMITS_PER_REPO}`, '--name-status', '--date=iso-strict', '--pretty=format:%x1e%H%x1f%an%x1f%aI%x1f%s%x1f%b%x1d'], { cwd: p.path, timeoutMs: 30_000 }).catch(() => null);
    if (!res || res.exitCode !== 0) return;
    const commits = res.stdout.split('\x1e').map((c) => c.trim()).filter(Boolean);
    this.db.transaction(() => {
      for (const c of commits) {
        const end = c.indexOf('\x1d');
        const head = end >= 0 ? c.slice(0, end) : c;
        const fileLines = end >= 0 ? c.slice(end + 1).split('\n') : [];
        const [sha, author, date, subject, body] = head.split('\x1f');
        if (!sha || !subject) continue;
        const source: SourceRef = { type: 'commit', ref: sha, context: p.path, label: `${sha.slice(0, 7)} ${subject}` };
        const commit = this.store.upsertEntity({
          type: 'commit',
          key: `${p.path}@${sha}`,
          name: redact(subject),
          summary: truncate(redact((body ?? '').trim()), 1000),
          projectId: p.id,
          props: { sha, author, repo: p.path },
          sources: [source],
          confidence: 1,
          provenance: 'derived',
          observedAt: date,
        });
        this.store.upsertEdge({ type: 'COMMIT_BELONGS_TO_PROJECT', fromId: commit.id, toId: projectEntityId, projectId: p.id, confidence: 1, provenance: 'derived' });
        const touched: string[] = [];
        for (const line of fileLines) {
          const m = /^([AMDRC])\d*\t(?:[^\t]+\t)?([^\t]+)$/.exec(line.trim());
          if (!m) continue;
          const fid = fileIds.get(m[2]!);
          if (fid) {
            touched.push(fid);
            this.store.upsertEdge({ type: 'COMMIT_MODIFIES_FILE', fromId: commit.id, toId: fid, projectId: p.id, confidence: 1, provenance: 'derived', sources: [source] });
          }
        }
        if (BUGFIX_RE.test(subject)) {
          const bug = this.store.upsertEntity({
            type: 'bug',
            key: `commit:${p.path}@${sha}`,
            name: redact(subject.replace(/^(fix|bugfix|hotfix)(\([^)]*\))?:\s*/i, '')),
            summary: 'Inferred from the commit message (a fix-like commit); not confirmed.',
            projectId: p.id,
            props: { sha },
            sources: [source],
            confidence: 0.6,
            provenance: 'inferred',
            observedAt: date,
          });
          this.store.upsertEdge({ type: 'BUG_FIXED_BY_COMMIT', fromId: bug.id, toId: commit.id, projectId: p.id, confidence: 0.6, provenance: 'inferred', sources: [source] });
          for (const fid of touched.slice(0, 20)) this.store.upsertEdge({ type: 'BUG_IN_FILE', fromId: bug.id, toId: fid, projectId: p.id, confidence: 0.5, provenance: 'inferred', sources: [source] });
        }
        r.commits++;
      }
    })();
  }

  private indexSkills(): void {
    const rows = this.db.prepare('SELECT id, name FROM skills').all() as Row[];
    for (const s of rows)
      this.store.upsertEntity({ type: 'skill', key: String(s.id), name: String(s.name), sources: [{ type: 'skill', ref: String(s.id) }], confidence: 1, provenance: 'derived' });
  }

  private indexConversations(r: IndexReport): void {
    const projects = this.app.projects.list();
    const rows = this.db.prepare('SELECT id, title, project_id, created_at, updated_at FROM conversations ORDER BY updated_at DESC LIMIT ?').all(MAX_CONVERSATIONS) as Row[];
    this.db.transaction(() => {
      for (const c of rows) {
        const title = String(c.title);
        const projectId = c.project_id == null ? null : String(c.project_id);
        const conv = this.store.upsertEntity({
          type: 'conversation',
          key: String(c.id),
          name: redact(title),
          projectId,
          sources: [{ type: 'conversation', ref: String(c.id), label: title }],
          confidence: 1,
          provenance: 'derived',
          observedAt: String(c.updated_at),
        });
        if (projectId) {
          const pe = this.store.findByKey('project', projectId);
          if (pe) this.store.upsertEdge({ type: 'CONVERSATION_DISCUSSES_PROJECT', fromId: conv.id, toId: pe.id, projectId, confidence: 1, provenance: 'derived' });
        } else {
          // A conversation without a project that names one in its title: a guess, kept as such.
          for (const p of projects) {
            if (p.name.length >= 3 && new RegExp(`\\b${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(title)) {
              const pe = this.store.findByKey('project', p.id);
              if (pe) this.store.upsertEdge({ type: 'CONVERSATION_DISCUSSES_PROJECT', fromId: conv.id, toId: pe.id, projectId: p.id, confidence: 0.6, provenance: 'inferred' });
            }
          }
        }
        r.conversations++;
      }
    })();
  }

  private indexTasks(r: IndexReport): void {
    const tasks = this.db.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?').all(MAX_TASKS) as Row[];
    this.db.transaction(() => {
      for (const t of tasks) {
        const id = String(t.id);
        const projectId = t.project_id == null ? null : String(t.project_id);
        const te = this.store.upsertEntity({
          type: 'task',
          key: id,
          name: redact(String(t.title)),
          summary: truncate(redact(String(t.description ?? '')), 600),
          projectId,
          props: { status: t.status },
          sources: [{ type: 'task', ref: id, label: String(t.title) }],
          confidence: 1,
          provenance: 'derived',
          observedAt: String(t.finished_at ?? t.created_at),
        });
        if (projectId) {
          const pe = this.store.findByKey('project', projectId);
          if (pe) this.store.upsertEdge({ type: 'TASK_BELONGS_TO_PROJECT', fromId: te.id, toId: pe.id, projectId, confidence: 1, provenance: 'derived' });
        }
        if (t.conversation_id) {
          const ce = this.store.findByKey('conversation', String(t.conversation_id));
          if (ce) this.store.upsertEdge({ type: 'CONVERSATION_HAS_TASK', fromId: ce.id, toId: te.id, projectId, confidence: 1, provenance: 'derived' });
        }
        for (const fc of this.db.prepare("SELECT DISTINCT path FROM file_changes WHERE task_id = ? AND kind != 'deleted'").all(id) as Row[]) {
          const fe = this.store.findByKey('file', String(fc.path));
          if (fe) this.store.upsertEdge({ type: 'TASK_MODIFIES_FILE', fromId: te.id, toId: fe.id, projectId: fe.projectId, confidence: 1, provenance: 'derived', sources: [{ type: 'task', ref: id }] });
        }
        for (const sr of this.db.prepare('SELECT DISTINCT skill_id FROM skill_runs WHERE task_id = ?').all(id) as Row[]) {
          const se = this.store.findByKey('skill', String(sr.skill_id));
          if (se) this.store.upsertEdge({ type: 'SKILL_USED_IN_TASK', fromId: se.id, toId: te.id, projectId, confidence: 1, provenance: 'derived' });
        }
        r.tasks++;
      }
      // A resumed engineering session: each later task continues (depends on) the previous one.
      for (const s of this.db.prepare('SELECT data FROM engineering_sessions').all() as Row[]) {
        const ids = (JSON.parse(String(s.data)) as { taskIds: string[] }).taskIds ?? [];
        for (let i = 1; i < ids.length; i++) {
          const a = this.store.findByKey('task', ids[i]!);
          const b = this.store.findByKey('task', ids[i - 1]!);
          if (a && b) this.store.upsertEdge({ type: 'TASK_DEPENDS_ON_TASK', fromId: a.id, toId: b.id, projectId: a.projectId, confidence: 1, provenance: 'derived' });
        }
      }
    })();
  }

  /** Decisions already saved in MEMORY.md become decision entities (the memory stays the source of truth). */
  private indexDecisions(r: IndexReport): void {
    const rows = this.db.prepare("SELECT * FROM memories WHERE kind = 'decision' AND status = 'active'").all() as Row[];
    this.db.transaction(() => {
      for (const m of rows) {
        const projectId = m.project_id == null ? null : String(m.project_id);
        const d = this.store.upsertEntity({
          type: 'decision',
          key: `memory:${String(m.id)}`,
          name: truncate(redact(String(m.content)), 160),
          summary: redact(String(m.content)),
          projectId,
          category: 'decision',
          sources: [{ type: 'memory', ref: String(m.id) }],
          confidence: 1,
          provenance: 'derived',
          observedAt: String(m.updated_at),
        });
        if (projectId) {
          const pe = this.store.findByKey('project', projectId);
          if (pe) this.store.upsertEdge({ type: 'DECISION_AFFECTS_PROJECT', fromId: d.id, toId: pe.id, projectId, confidence: 1, provenance: 'derived' });
        }
        r.decisions++;
      }
    })();
  }

  /** Engineering review findings become problem records linked to their file and task. */
  private indexFindings(r: IndexReport): void {
    const sessions = this.db.prepare('SELECT data FROM engineering_sessions').all() as Row[];
    this.db.transaction(() => {
      for (const row of sessions) {
        const s = JSON.parse(String(row.data)) as { id: string; taskId: string; projectId: string | null; title: string; findings: Array<{ id: string; severity: string; title: string; file: string | null; line: number | null; detail: string; source: string }>; updatedAt: string };
        for (const f of s.findings ?? []) {
          const k = this.store.upsertEntity({
            type: 'knowledge',
            key: `finding:${s.id}:${f.id}`,
            name: redact(f.title),
            summary: redact(f.detail),
            projectId: s.projectId,
            category: 'problem',
            props: { severity: f.severity, file: f.file, line: f.line, reviewer: f.source },
            sources: [{ type: 'engineering', ref: s.id, label: s.title }, { type: 'task', ref: s.taskId }],
            confidence: 0.8,
            provenance: 'agent',
            observedAt: s.updatedAt,
          });
          const te = this.store.findByKey('task', s.taskId);
          if (te) this.store.upsertEdge({ type: 'KNOWLEDGE_FROM', fromId: k.id, toId: te.id, projectId: s.projectId, confidence: 1, provenance: 'derived' });
          if (f.file) {
            const fe = this.store.findByKey('file', f.file) ?? this.findFileBySuffix(f.file, s.projectId);
            if (fe) this.store.upsertEdge({ type: 'KNOWLEDGE_ABOUT', fromId: k.id, toId: fe.id, projectId: s.projectId, confidence: 0.9, provenance: 'derived' });
          }
          r.findings++;
        }
      }
    })();
  }

  /** "src/login.ts" → the project file entity whose path ends with it. */
  findFileBySuffix(rel: string, projectId: string | null) {
    const clean = rel.replace(/^\.?\//, '');
    const row = this.db
      .prepare(`SELECT id FROM kg_entities WHERE type = 'file' AND status = 'active' AND (key = ? OR key LIKE ?) ${projectId ? 'AND project_id = ?' : ''} LIMIT 1`)
      .get(...[clean, `%/${clean}`, ...(projectId ? [projectId] : [])]) as Row | undefined;
    return row ? this.store.getEntity(String(row.id)) : null;
  }
}
