import type {
  ActivityLog,
  ActivityQuery,
  Approval,
  ApprovalStatus,
  Conversation,
  FileChange,
  FridayErrorInfo,
  KnowledgeHit,
  Message,
  PlanStep,
  Project,
  RiskLevel,
  Task,
  TaskStatus,
  ToolExecution,
  ToolExecutionStatus,
  UsageSummary,
} from '@shared/types';
import { FridayError } from '../core/errors';
import { newId, nowIso } from '../core/util';
import { ftsQuery, type Db } from './database';

type Row = Record<string, unknown>;
const json = <T>(v: unknown, fallback: T): T => {
  if (typeof v !== 'string' || !v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
};
const str = (v: unknown): string => (v == null ? '' : String(v));
const strOrNull = (v: unknown): string | null => (v == null ? null : String(v));

// ============================================================ key/value

export class KvRepo {
  constructor(private readonly db: Db) {}
  get<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as Row | undefined;
    return row ? json<T | null>(row.value, null) : null;
  }
  set(key: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
      .run(key, JSON.stringify(value), nowIso());
  }
  delete(key: string): void {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }
}

// ============================================================ conversations & messages

interface MessageMeta {
  tools?: Message['tools'];
  sources?: Message['sources'];
  memoryRefs?: Message['memoryRefs'];
  usage?: Message['usage'];
  skills?: Message['skills'];
}

const toConversation = (r: Row): Conversation => ({
  id: str(r.id),
  title: str(r.title),
  projectId: strOrNull(r.project_id),
  source: strOrNull(r.source),
  model: strOrNull(r.model),
  createdAt: str(r.created_at),
  updatedAt: str(r.updated_at),
  messageCount: r.message_count == null ? undefined : Number(r.message_count),
});

const toMessage = (r: Row): Message => {
  const meta = json<MessageMeta>(r.meta, {});
  return {
    id: str(r.id),
    conversationId: str(r.conversation_id),
    role: r.role as Message['role'],
    text: str(r.text),
    createdAt: str(r.created_at),
    taskId: strOrNull(r.task_id),
    status: r.status as Message['status'],
    error: json<FridayErrorInfo | undefined>(r.error, undefined),
    ...meta,
  };
};

export class ConversationRepo {
  constructor(private readonly db: Db) {}

  create(title: string, projectId: string | null = null): Conversation {
    const now = nowIso();
    const id = newId();
    this.db.prepare('INSERT INTO conversations (id, title, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, title, projectId, now, now);
    return this.get(id);
  }

  get(id: string): Conversation {
    const row = this.db
      .prepare('SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count FROM conversations c WHERE c.id = ?')
      .get(id) as Row | undefined;
    if (!row) throw new FridayError('not_found', 'Conversation not found');
    return toConversation(row);
  }

  find(id: string): Conversation | null {
    try {
      return this.get(id);
    } catch {
      return null;
    }
  }

  list(opts: { limit?: number; offset?: number; search?: string; projectId?: string } = {}): Conversation[] {
    const limit = Math.min(opts.limit ?? 50, 500);
    const offset = opts.offset ?? 0;
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.search) {
      where.push('c.title LIKE ?');
      params.push(`%${opts.search}%`);
    }
    if (opts.projectId) {
      where.push('c.project_id = ?');
      params.push(opts.projectId);
    }
    const sql = `SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
      FROM conversations c ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY c.updated_at DESC LIMIT ? OFFSET ?`;
    return (this.db.prepare(sql).all(...params, limit, offset) as Row[]).map(toConversation);
  }

  /**
   * Import a conversation from another app in one transaction, keeping original timestamps.
   * Returns null when (source, externalId) was already imported.
   */
  importConversation(c: { source: string; externalId: string; title: string; createdAt: string; updatedAt: string; messages: Array<{ role: 'user' | 'assistant'; text: string; createdAt: string }> }): Conversation | null {
    const exists = this.db.prepare('SELECT id FROM conversations WHERE source = ? AND external_id = ?').get(c.source, c.externalId);
    if (exists) return null;
    const id = newId();
    const tx = this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO conversations (id, title, project_id, created_at, updated_at, source, external_id) VALUES (?, ?, NULL, ?, ?, ?, ?)')
        .run(id, c.title, c.createdAt, c.updatedAt, c.source, c.externalId);
      const ins = this.db.prepare("INSERT INTO messages (id, conversation_id, role, text, status, error, task_id, meta, created_at) VALUES (?, ?, ?, ?, 'complete', NULL, NULL, '{}', ?)");
      for (const m of c.messages) ins.run(newId(), id, m.role, m.text, m.createdAt);
    });
    tx();
    return this.get(id);
  }

  /** Imported conversations, newest first. */
  /**
   * Insert an imported conversation, or refresh it if it has grown since the last import
   * (used by live sync). Messages are replaced wholesale; FTS is kept in step by triggers.
   */
  upsertImported(c: { source: string; externalId: string; title: string; createdAt: string; updatedAt: string; messages: Array<{ role: 'user' | 'assistant'; text: string; createdAt: string }> }): { id: string; change: 'inserted' | 'updated' | 'unchanged' } {
    const row = this.db.prepare('SELECT id FROM conversations WHERE source = ? AND external_id = ?').get(c.source, c.externalId) as { id: string } | undefined;
    if (!row) return { id: this.importConversation(c)!.id, change: 'inserted' };
    const cur = this.db.prepare('SELECT COUNT(*) AS n, MAX(created_at) AS last FROM messages WHERE conversation_id = ?').get(row.id) as { n: number; last: string | null };
    const lastText = (this.db.prepare('SELECT text FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(row.id) as { text: string } | undefined)?.text;
    if (cur.n === c.messages.length && lastText === c.messages.at(-1)?.text) return { id: row.id, change: 'unchanged' };
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(row.id);
      const ins = this.db.prepare("INSERT INTO messages (id, conversation_id, role, text, status, error, task_id, meta, created_at) VALUES (?, ?, ?, ?, 'complete', NULL, NULL, '{}', ?)");
      for (const m of c.messages) ins.run(newId(), row.id, m.role, m.text, m.createdAt);
      this.db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(c.title, c.updatedAt, row.id);
    });
    tx();
    return { id: row.id, change: 'updated' };
  }

  imported(limit = 1000): Conversation[] {
    return (this.db.prepare('SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count FROM conversations c WHERE c.source IS NOT NULL ORDER BY c.updated_at DESC LIMIT ?').all(limit) as Row[]).map(toConversation);
  }

  /** `touch: false` keeps the conversation's place in the recent list (a manual rename isn't new activity). */
  rename(id: string, title: string, opts: { touch?: boolean } = {}): Conversation {
    if (opts.touch === false) this.db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, id);
    else this.db.prepare('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?').run(title, nowIso(), id);
    return this.get(id);
  }

  setModel(id: string, model: string | null): void {
    this.db.prepare('UPDATE conversations SET model = ? WHERE id = ?').run(model, id);
  }

  setProject(id: string, projectId: string | null): void {
    this.db.prepare('UPDATE conversations SET project_id = ? WHERE id = ?').run(projectId, id);
  }

  touch(id: string): void {
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(nowIso(), id);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM conversations').get() as { n: number }).n;
  }

  addMessage(m: Omit<Message, 'id' | 'createdAt'> & { id?: string; createdAt?: string }): Message {
    const id = m.id ?? newId();
    const meta: MessageMeta = { tools: m.tools, sources: m.sources, memoryRefs: m.memoryRefs, usage: m.usage, skills: m.skills?.length ? m.skills : undefined };
    this.db
      .prepare('INSERT INTO messages (id, conversation_id, role, text, status, error, task_id, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, m.conversationId, m.role, m.text, m.status, m.error ? JSON.stringify(m.error) : null, m.taskId, JSON.stringify(meta), m.createdAt ?? nowIso());
    this.touch(m.conversationId);
    return this.getMessage(id);
  }

  getMessage(id: string): Message {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new FridayError('not_found', 'Message not found');
    return toMessage(row);
  }

  messages(conversationId: string, limit?: number): Message[] {
    if (limit) {
      const rows = this.db
        .prepare('SELECT * FROM (SELECT rowid AS rid, * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?) ORDER BY created_at ASC, rid ASC')
        .all(conversationId, limit) as Row[];
      return rows.map(toMessage);
    }
    return (this.db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC').all(conversationId) as Row[]).map(toMessage);
  }

  deleteMessage(id: string): void {
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
  }

  searchMessages(query: string, limit = 10, excludeConversationId?: string): KnowledgeHit[] {
    const match = ftsQuery(query);
    if (!match) return [];
    const rows = this.db
      .prepare(
        `SELECT m.id, m.conversation_id, m.role, m.created_at, c.title,
           snippet(messages_fts, 0, '«', '»', '…', 24) AS snip, bm25(messages_fts) AS score
         FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
         JOIN conversations c ON c.id = m.conversation_id
         WHERE messages_fts MATCH ? ${excludeConversationId ? 'AND m.conversation_id != ?' : ''}
         ORDER BY score LIMIT ?`,
      )
      .all(...[match, ...(excludeConversationId ? [excludeConversationId] : []), limit]) as Row[];
    return rows.map((r) => ({
      id: str(r.id),
      sourceType: 'conversation' as const,
      path: null,
      title: `${str(r.title)} (${str(r.role)}, ${str(r.created_at).slice(0, 10)})`,
      snippet: str(r.snip),
      score: -Number(r.score),
      refId: str(r.conversation_id),
    }));
  }
}

// ============================================================ tasks, tools, approvals

const toTask = (r: Row, plan: PlanStep[]): Task => ({
  id: str(r.id),
  title: str(r.title),
  description: str(r.description),
  status: r.status as TaskStatus,
  conversationId: strOrNull(r.conversation_id),
  projectId: strOrNull(r.project_id),
  plan,
  progress: Number(r.progress),
  iterations: Number(r.iterations),
  retryCount: Number(r.retry_count),
  error: json<FridayErrorInfo | null>(r.error, null),
  finalReport: strOrNull(r.final_report),
  createdAt: str(r.created_at),
  startedAt: strOrNull(r.started_at),
  finishedAt: strOrNull(r.finished_at),
  updatedAt: str(r.updated_at),
});

const toToolExecution = (r: Row): ToolExecution => ({
  id: str(r.id),
  taskId: strOrNull(r.task_id),
  conversationId: strOrNull(r.conversation_id),
  tool: str(r.tool),
  input: json<unknown>(r.input, null),
  output: strOrNull(r.output),
  status: r.status as ToolExecutionStatus,
  risk: r.risk as RiskLevel,
  error: strOrNull(r.error),
  exitCode: r.exit_code == null ? null : Number(r.exit_code),
  durationMs: r.duration_ms == null ? null : Number(r.duration_ms),
  createdAt: str(r.created_at),
  finishedAt: strOrNull(r.finished_at),
});

const toApproval = (r: Row): Approval => ({
  id: str(r.id),
  taskId: strOrNull(r.task_id),
  conversationId: strOrNull(r.conversation_id),
  tool: str(r.tool),
  summary: str(r.summary),
  reason: str(r.reason),
  risk: r.risk as RiskLevel,
  input: json<unknown>(r.input, null),
  status: r.status as ApprovalStatus,
  createdAt: str(r.created_at),
  resolvedAt: strOrNull(r.resolved_at),
});

const TERMINAL_STATUSES: TaskStatus[] = ['completed', 'failed', 'cancelled', 'interrupted'];

export class TaskRepo {
  constructor(private readonly db: Db) {}

  create(input: { title: string; description: string; conversationId: string | null; projectId: string | null }): Task {
    const now = nowIso();
    const id = newId();
    this.db
      .prepare(`INSERT INTO tasks (id, title, description, status, conversation_id, project_id, created_at, started_at, updated_at)
        VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?)`)
      .run(id, input.title, input.description, input.conversationId, input.projectId, now, now, now);
    return this.get(id);
  }

  get(id: string): Task {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new FridayError('not_found', 'Task not found');
    return toTask(row, this.plan(id));
  }

  list(opts: { status?: string; limit?: number; offset?: number; projectId?: string } = {}): Task[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.status === 'active') where.push("status IN ('pending','running','awaiting_approval')");
    else if (opts.status) {
      where.push('status = ?');
      params.push(opts.status);
    }
    if (opts.projectId) {
      where.push('project_id = ?');
      params.push(opts.projectId);
    }
    const rows = this.db
      .prepare(`SELECT * FROM tasks ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
      .all(...params, Math.min(opts.limit ?? 50, 500), opts.offset ?? 0) as Row[];
    return rows.map((r) => toTask(r, this.plan(str(r.id))));
  }

  countByStatus(status: TaskStatus): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE status = ?').get(status) as { n: number }).n;
  }

  update(id: string, patch: Partial<{ status: TaskStatus; progress: number; iterations: number; retryCount: number; error: FridayErrorInfo | null; finalReport: string | null; title: string; projectId: string | null }>): Task {
    const sets: string[] = [];
    const params: unknown[] = [];
    const add = (col: string, v: unknown) => {
      sets.push(`${col} = ?`);
      params.push(v);
    };
    if (patch.status !== undefined) {
      add('status', patch.status);
      if (TERMINAL_STATUSES.includes(patch.status)) add('finished_at', nowIso());
    }
    if (patch.progress !== undefined) add('progress', Math.max(0, Math.min(1, patch.progress)));
    if (patch.iterations !== undefined) add('iterations', patch.iterations);
    if (patch.retryCount !== undefined) add('retry_count', patch.retryCount);
    if (patch.error !== undefined) add('error', patch.error ? JSON.stringify(patch.error) : null);
    if (patch.finalReport !== undefined) add('final_report', patch.finalReport);
    if (patch.title !== undefined) add('title', patch.title);
    if (patch.projectId !== undefined) add('project_id', patch.projectId);
    add('updated_at', nowIso());
    this.db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
    return this.get(id);
  }

  plan(taskId: string): PlanStep[] {
    return (this.db.prepare('SELECT * FROM task_steps WHERE task_id = ? ORDER BY idx').all(taskId) as Row[]).map((r) => ({
      id: str(r.id),
      title: str(r.title),
      status: r.status as PlanStep['status'],
      note: r.note == null ? undefined : str(r.note),
    }));
  }

  /** Replace the plan atomically. */
  setPlan(taskId: string, steps: Array<Pick<PlanStep, 'title' | 'status'> & { note?: string }>): PlanStep[] {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM task_steps WHERE task_id = ?').run(taskId);
      const ins = this.db.prepare('INSERT INTO task_steps (id, task_id, idx, title, status, note, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      steps.forEach((s, i) => ins.run(newId(), taskId, i, s.title, s.status, s.note ?? null, nowIso()));
      const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
      this.db.prepare('UPDATE tasks SET progress = ?, updated_at = ? WHERE id = ?').run(steps.length ? done / steps.length : 0, nowIso(), taskId);
    });
    tx();
    return this.plan(taskId);
  }

  /** On startup: anything left running is marked interrupted; it cannot be resumed blindly. */
  markInterrupted(): number {
    const now = nowIso();
    const info = this.db
      .prepare(`UPDATE tasks SET status = 'interrupted', finished_at = ?, updated_at = ?,
        error = ? WHERE status IN ('pending','running','awaiting_approval')`)
      .run(now, now, JSON.stringify({ category: 'internal', message: 'FRIDAY was closed while this task was running. Review the tool log before re-running it.', retryable: true } satisfies FridayErrorInfo));
    this.db.prepare("UPDATE approvals SET status = 'expired', resolved_at = ? WHERE status = 'pending'").run(now);
    this.db.prepare("UPDATE tool_executions SET status = 'cancelled', finished_at = ? WHERE status IN ('pending','running','awaiting_approval')").run(now);
    return info.changes;
  }

  // ---- tool executions
  startTool(input: { taskId: string | null; conversationId: string | null; tool: string; input: unknown; risk: RiskLevel; status?: ToolExecutionStatus }): ToolExecution {
    const id = newId();
    this.db
      .prepare('INSERT INTO tool_executions (id, task_id, conversation_id, tool, input, status, risk, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.taskId, input.conversationId, input.tool, JSON.stringify(input.input ?? null), input.status ?? 'running', input.risk, nowIso());
    return this.getTool(id);
  }

  finishTool(id: string, patch: { status: ToolExecutionStatus; output?: string | null; error?: string | null; exitCode?: number | null; durationMs?: number }): ToolExecution {
    this.db
      .prepare('UPDATE tool_executions SET status = ?, output = ?, error = ?, exit_code = ?, duration_ms = ?, finished_at = ? WHERE id = ?')
      .run(patch.status, patch.output ?? null, patch.error ?? null, patch.exitCode ?? null, patch.durationMs ?? null, nowIso(), id);
    return this.getTool(id);
  }

  setToolStatus(id: string, status: ToolExecutionStatus): void {
    this.db.prepare('UPDATE tool_executions SET status = ? WHERE id = ?').run(status, id);
  }

  getTool(id: string): ToolExecution {
    return toToolExecution(this.db.prepare('SELECT * FROM tool_executions WHERE id = ?').get(id) as Row);
  }

  tools(taskId: string): ToolExecution[] {
    return (this.db.prepare('SELECT * FROM tool_executions WHERE task_id = ? ORDER BY created_at, rowid').all(taskId) as Row[]).map(toToolExecution);
  }

  // ---- file changes
  recordFileChange(taskId: string | null, filePath: string, kind: FileChange['kind'], detail: string | null = null): void {
    this.db.prepare('INSERT INTO file_changes (id, task_id, path, kind, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(newId(), taskId, filePath, kind, detail, nowIso());
  }

  fileChanges(taskId: string): FileChange[] {
    return (this.db.prepare('SELECT * FROM file_changes WHERE task_id = ? ORDER BY created_at, rowid').all(taskId) as Row[]).map((r) => ({
      id: str(r.id),
      taskId: strOrNull(r.task_id),
      path: str(r.path),
      kind: r.kind as FileChange['kind'],
      detail: strOrNull(r.detail),
      createdAt: str(r.created_at),
    }));
  }

  /** Paths this task created (used to allow re-writing a file FRIDAY itself just created). */
  createdPaths(taskId: string): Set<string> {
    return new Set((this.db.prepare("SELECT path FROM file_changes WHERE task_id = ? AND kind = 'created'").all(taskId) as Row[]).map((r) => str(r.path)));
  }

  // ---- approvals
  createApproval(a: Omit<Approval, 'id' | 'status' | 'createdAt' | 'resolvedAt'>): Approval {
    const id = newId();
    this.db
      .prepare(`INSERT INTO approvals (id, task_id, conversation_id, tool, summary, reason, risk, input, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
      .run(id, a.taskId, a.conversationId, a.tool, a.summary, a.reason, a.risk, JSON.stringify(a.input ?? null), nowIso());
    return this.getApproval(id);
  }

  resolveApproval(id: string, status: Exclude<ApprovalStatus, 'pending'>): Approval {
    const info = this.db.prepare("UPDATE approvals SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'").run(status, nowIso(), id);
    if (info.changes === 0) {
      const existing = this.getApproval(id);
      throw new FridayError('conflict', `Approval is already ${existing.status}`);
    }
    return this.getApproval(id);
  }

  getApproval(id: string): Approval {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new FridayError('not_found', 'Approval not found');
    return toApproval(row);
  }

  approvals(opts: { status?: ApprovalStatus; taskId?: string; limit?: number } = {}): Approval[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.status) {
      where.push('status = ?');
      params.push(opts.status);
    }
    if (opts.taskId) {
      where.push('task_id = ?');
      params.push(opts.taskId);
    }
    return (this.db
      .prepare(`SELECT * FROM approvals ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 100) as Row[]).map(toApproval);
  }
}

// ============================================================ activity

export class ActivityRepo {
  constructor(private readonly db: Db) {}

  insert(entry: Omit<ActivityLog, 'id' | 'createdAt'>): ActivityLog {
    const id = newId();
    const createdAt = nowIso();
    this.db
      .prepare('INSERT INTO activity_logs (id, level, category, action, summary, details, task_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, entry.level, entry.category, entry.action, entry.summary, entry.details == null ? null : JSON.stringify(entry.details), entry.taskId, createdAt);
    return { ...entry, id, createdAt };
  }

  list(q: ActivityQuery = {}): ActivityLog[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.category) {
      where.push('category = ?');
      params.push(q.category);
    }
    if (q.level) {
      where.push('level = ?');
      params.push(q.level);
    }
    if (q.taskId) {
      where.push('task_id = ?');
      params.push(q.taskId);
    }
    if (q.before) {
      where.push('created_at < ?');
      params.push(q.before);
    }
    if (q.search) {
      where.push('(summary LIKE ? OR action LIKE ? OR details LIKE ?)');
      const like = `%${q.search}%`;
      params.push(like, like, like);
    }
    const rows = this.db
      .prepare(`SELECT * FROM activity_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(...params, Math.min(q.limit ?? 100, 5000)) as Row[];
    return rows.map((r) => ({
      id: str(r.id),
      level: r.level as ActivityLog['level'],
      category: r.category as ActivityLog['category'],
      action: str(r.action),
      summary: str(r.summary),
      details: json<unknown>(r.details, null),
      taskId: strOrNull(r.task_id),
      createdAt: str(r.created_at),
    }));
  }

  prune(retentionDays: number): number {
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
    return this.db.prepare('DELETE FROM activity_logs WHERE created_at < ?').run(cutoff).changes;
  }
}

// ============================================================ projects

const toProject = (r: Row): Project => ({
  id: str(r.id),
  name: str(r.name),
  description: str(r.description),
  path: str(r.path),
  technologies: json<string[]>(r.technologies, []),
  buildCommands: json<string[]>(r.build_commands, []),
  testCommands: json<string[]>(r.test_commands, []),
  status: r.status as Project['status'],
  createdByFriday: Number(r.created_by_friday) === 1,
  excludes: json<string[]>(r.excludes, []),
  createdAt: str(r.created_at),
  updatedAt: str(r.updated_at),
  lastActivityAt: strOrNull(r.last_activity_at),
  indexedAt: strOrNull(r.indexed_at),
  fileCount: Number(r.file_count),
});

export class ProjectRepo {
  constructor(private readonly db: Db) {}

  create(p: Pick<Project, 'name' | 'description' | 'path' | 'technologies' | 'buildCommands' | 'testCommands' | 'createdByFriday'>): Project {
    const id = newId();
    const now = nowIso();
    this.db
      .prepare(`INSERT INTO projects (id, name, description, path, technologies, build_commands, test_commands, created_by_friday, created_at, updated_at, last_activity_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, p.name, p.description, p.path, JSON.stringify(p.technologies), JSON.stringify(p.buildCommands), JSON.stringify(p.testCommands), p.createdByFriday ? 1 : 0, now, now, now);
    return this.get(id);
  }

  get(id: string): Project {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw new FridayError('not_found', 'Project not found');
    return toProject(row);
  }

  findByPath(p: string): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE path = ?').get(p) as Row | undefined;
    return row ? toProject(row) : null;
  }

  list(): Project[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY COALESCE(last_activity_at, updated_at) DESC').all() as Row[]).map(toProject);
  }

  update(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'technologies' | 'buildCommands' | 'testCommands' | 'status' | 'excludes' | 'fileCount' | 'indexedAt'>>): Project {
    const cols: Record<string, unknown> = {};
    if (patch.name !== undefined) cols.name = patch.name;
    if (patch.description !== undefined) cols.description = patch.description;
    if (patch.technologies !== undefined) cols.technologies = JSON.stringify(patch.technologies);
    if (patch.buildCommands !== undefined) cols.build_commands = JSON.stringify(patch.buildCommands);
    if (patch.testCommands !== undefined) cols.test_commands = JSON.stringify(patch.testCommands);
    if (patch.status !== undefined) cols.status = patch.status;
    if (patch.excludes !== undefined) cols.excludes = JSON.stringify(patch.excludes);
    if (patch.fileCount !== undefined) cols.file_count = patch.fileCount;
    if (patch.indexedAt !== undefined) cols.indexed_at = patch.indexedAt;
    cols.updated_at = nowIso();
    const keys = Object.keys(cols);
    this.db.prepare(`UPDATE projects SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => cols[k]), id);
    return this.get(id);
  }

  touch(id: string): void {
    this.db.prepare('UPDATE projects SET last_activity_at = ? WHERE id = ?').run(nowIso(), id);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  replaceFiles(projectId: string, files: Array<{ relPath: string; size: number; mtimeMs: number; language: string | null }>): void {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM project_files WHERE project_id = ?').run(projectId);
      const ins = this.db.prepare('INSERT INTO project_files (project_id, rel_path, size, mtime_ms, language) VALUES (?, ?, ?, ?, ?)');
      for (const f of files) ins.run(projectId, f.relPath, f.size, Math.round(f.mtimeMs), f.language);
      this.db.prepare('UPDATE projects SET file_count = ?, indexed_at = ?, updated_at = ? WHERE id = ?').run(files.length, nowIso(), nowIso(), projectId);
    });
    tx();
  }

  files(projectId: string, opts: { pattern?: string; limit?: number } = {}): Array<{ relPath: string; size: number; language: string | null }> {
    const rows = this.db
      .prepare(`SELECT rel_path, size, language FROM project_files WHERE project_id = ? ${opts.pattern ? 'AND rel_path LIKE ?' : ''} ORDER BY rel_path LIMIT ?`)
      .all(...[projectId, ...(opts.pattern ? [`%${opts.pattern}%`] : []), opts.limit ?? 1000]) as Row[];
    return rows.map((r) => ({ relPath: str(r.rel_path), size: Number(r.size), language: strOrNull(r.language) }));
  }

  languageStats(projectId: string): Array<{ language: string; files: number }> {
    return (this.db
      .prepare('SELECT language, COUNT(*) AS n FROM project_files WHERE project_id = ? AND language IS NOT NULL GROUP BY language ORDER BY n DESC')
      .all(projectId) as Row[]).map((r) => ({ language: str(r.language), files: Number(r.n) }));
  }
}

// ============================================================ token usage

const EMPTY_TOTALS = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, calls: 0 };
const TOTALS_SQL = `COALESCE(SUM(input_tokens),0) AS i, COALESCE(SUM(output_tokens),0) AS o,
  COALESCE(SUM(cache_read_tokens),0) AS cr, COALESCE(SUM(cache_write_tokens),0) AS cw, COUNT(*) AS n`;
const toTotals = (r: Row | undefined) =>
  r ? { inputTokens: Number(r.i), outputTokens: Number(r.o), cacheReadTokens: Number(r.cr), cacheWriteTokens: Number(r.cw), calls: Number(r.n) } : { ...EMPTY_TOTALS };

const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export class UsageRepo {
  constructor(private readonly db: Db) {}

  record(e: { provider: string; model: string; inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; conversationId: string | null; taskId: string | null }): void {
    if (!e.inputTokens && !e.outputTokens && !e.cacheReadTokens && !e.cacheWriteTokens) return;
    this.db
      .prepare(`INSERT INTO usage_events (id, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, conversation_id, task_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(newId(), e.provider, e.model || 'unknown', e.inputTokens, e.outputTokens, e.cacheReadTokens ?? 0, e.cacheWriteTokens ?? 0, e.conversationId, e.taskId, nowIso());
  }

  totalsSince(iso: string | null, conversationId?: string): UsageSummary['today'] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (iso) {
      where.push('created_at >= ?');
      params.push(iso);
    }
    if (conversationId) {
      where.push('conversation_id = ?');
      params.push(conversationId);
    }
    return toTotals(this.db.prepare(`SELECT ${TOTALS_SQL} FROM usage_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`).get(...params) as Row);
  }

  summary(now = new Date()): UsageSummary {
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const daysAgo = (n: number) => new Date(startOfToday.getTime() - n * 86_400_000);
    const rows = this.db
      .prepare(`SELECT date(created_at, 'localtime') AS day, ${TOTALS_SQL} FROM usage_events WHERE created_at >= ? GROUP BY day`)
      .all(daysAgo(13).toISOString()) as Row[];
    const byDay = new Map(rows.map((r) => [String(r.day), toTotals(r)]));
    const daily = Array.from({ length: 14 }, (_, i) => {
      const date = localDay(daysAgo(13 - i));
      return { date, ...(byDay.get(date) ?? { ...EMPTY_TOTALS }) };
    });
    const byModel = (this.db.prepare(`SELECT provider, model, ${TOTALS_SQL} FROM usage_events GROUP BY provider, model ORDER BY (i + o) DESC LIMIT 20`).all() as Row[]).map((r) => ({
      provider: str(r.provider),
      model: str(r.model),
      ...toTotals(r),
    }));
    const byConversation = (this.db
      .prepare(`SELECT u.conversation_id AS cid, COALESCE(c.title, '(deleted conversation)') AS title, ${TOTALS_SQL.replace(/\b(input_tokens|output_tokens|cache_read_tokens|cache_write_tokens)\b/g, 'u.$1')}
        FROM usage_events u LEFT JOIN conversations c ON c.id = u.conversation_id
        WHERE u.conversation_id IS NOT NULL GROUP BY u.conversation_id ORDER BY (i + o) DESC LIMIT 10`)
      .all() as Row[]).map((r) => ({ conversationId: str(r.cid), title: str(r.title), ...toTotals(r) }));
    const first = this.db.prepare('SELECT MIN(created_at) AS m FROM usage_events').get() as Row;
    return {
      today: this.totalsSince(startOfToday.toISOString()),
      last7Days: this.totalsSince(daysAgo(6).toISOString()),
      last30Days: this.totalsSince(daysAgo(29).toISOString()),
      allTime: this.totalsSince(null),
      daily,
      byModel,
      byConversation,
      since: strOrNull(first.m),
    };
  }
}
