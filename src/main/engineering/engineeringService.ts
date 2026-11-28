import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentEvent, FileChange, ToolExecution } from '@shared/types';
import type {
  EngineeringAgent,
  EngineeringDetail,
  EngineeringFinding,
  EngineeringSession,
  EngineeringStage,
  EngineeringStatus,
  EngineeringWorkflow,
  RollbackResult,
  VerificationEntry,
} from '@shared/engineering';
import type { Db } from '../db/database';
import type { TaskRepo } from '../db/repos';
import type { Logger } from '../core/logger';
import type { DataPaths } from '../core/paths';
import type { PathGuard } from '../security/pathGuard';
import { FridayError } from '../core/errors';
import { newId, nowIso } from '../core/util';

type Row = Record<string, unknown>;

/** Originals larger than this are not copied (the snapshot records that rollback can't restore them). */
const MAX_SNAPSHOT_BYTES = 10 * 1024 * 1024;

const COMMAND_KINDS: Array<[VerificationEntry['kind'], RegExp]> = [
  ['typecheck', /\b(tsc|typecheck|type-check|mypy|pyright|flow)\b/],
  ['lint', /\b(lint|eslint|ktlint|detekt|swiftlint|ruff|flake8|clippy|analyze|vet)\b/],
  ['audit', /\b(audit|outdated)\b/],
  ['test', /\b(test|tests|vitest|jest|mocha|pytest|xctest|spec|check)\b/],
  ['build', /\b(build|assemble\w*|compile|bundle|archive|install\w*Debug)\b/],
];

/** Classify a recorded run_command / git execution as a verification step. */
export function verificationFrom(exec: ToolExecution): VerificationEntry | null {
  if (exec.tool !== 'run_command') return null;
  const input = (exec.input ?? {}) as { program?: string; args?: string[] };
  const command = [input.program ?? '', ...(input.args ?? [])].join(' ').trim();
  const kind = COMMAND_KINDS.find(([, re]) => re.test(command))?.[0];
  if (!kind) return null;
  const ran = exec.status === 'succeeded' || exec.status === 'failed';
  return {
    executionId: exec.id,
    kind,
    command,
    exitCode: exec.exitCode,
    status: ran && exec.exitCode === 0 ? 'verified' : ran && exec.exitCode !== null ? 'failed' : 'not_run',
    durationMs: exec.durationMs,
    at: exec.finishedAt ?? exec.createdAt,
  };
}

/**
 * Engineering Mode sessions. A session follows one engineering request across its tasks (a resume
 * adds a task), records the workflow and pipeline stage (each stage change is a checkpoint), the
 * agents and findings, and keeps the original of every file the session changes so it can be
 * rolled back. What was executed and verified is always derived from FRIDAY's own records.
 */
export class EngineeringService {
  constructor(
    private readonly db: Db,
    private readonly tasks: TaskRepo,
    private readonly paths: DataPaths,
    private readonly pathGuard: PathGuard,
    private readonly logger: Logger,
    private readonly emit: (e: AgentEvent) => void,
  ) {
    // Nothing runs at startup: sessions left active were interrupted (quit, crash, power loss).
    const stale = this.db.prepare("SELECT id FROM engineering_sessions WHERE status = 'active'").all() as Row[];
    for (const r of stale) this.mutate(String(r.id), (s) => void (s.status = 'interrupted'));
    if (stale.length) this.logger.warn('task', 'engineering.interrupted', `${stale.length} engineering session(s) were interrupted and can be resumed`);
  }

  private dir(sessionId: string): string {
    return path.join(this.paths.root, 'engineering', sessionId);
  }

  private read(id: string): EngineeringSession | null {
    const row = this.db.prepare('SELECT data FROM engineering_sessions WHERE id = ?').get(id) as Row | undefined;
    return row ? (JSON.parse(String(row.data)) as EngineeringSession) : null;
  }

  private write(s: EngineeringSession): EngineeringSession {
    s.updatedAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO engineering_sessions (id, conversation_id, status, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, data = excluded.data, updated_at = excluded.updated_at`,
      )
      .run(s.id, s.conversationId, s.status, JSON.stringify(s), s.createdAt, s.updatedAt);
    this.emit({ type: 'engineering_updated', session: s });
    return s;
  }

  private mutate(id: string, fn: (s: EngineeringSession) => void): EngineeringSession {
    const s = this.read(id);
    if (!s) throw new FridayError('not_found', 'Engineering session not found');
    fn(s);
    return this.write(s);
  }

  get(id: string): EngineeringSession {
    const s = this.read(id);
    if (!s) throw new FridayError('not_found', 'Engineering session not found');
    return s;
  }

  list(limit = 50): EngineeringSession[] {
    return (this.db.prepare('SELECT data FROM engineering_sessions ORDER BY updated_at DESC LIMIT ?').all(limit) as Row[]).map(
      (r) => JSON.parse(String(r.data)) as EngineeringSession,
    );
  }

  forTask(taskId: string | null): EngineeringSession | null {
    if (!taskId) return null;
    const row = this.db.prepare('SELECT session_id FROM engineering_tasks WHERE task_id = ?').get(taskId) as Row | undefined;
    return row ? this.read(String(row.session_id)) : null;
  }

  /** Start a session for a task, or attach the task to an existing session (resume). */
  attach(taskId: string, o: { title: string; conversationId: string | null; projectId: string | null; sessionId?: string }): EngineeringSession {
    const existing = this.forTask(taskId);
    if (existing) return existing;
    const now = nowIso();
    let s: EngineeringSession;
    const resume = o.sessionId ? this.read(o.sessionId) : null;
    if (resume) {
      s = resume;
      s.taskIds = [...new Set([...s.taskIds, taskId])];
      s.taskId = taskId;
      s.status = 'active';
      s.finishedAt = null;
      s.stages.push({ stage: s.stage, note: 'Resumed from checkpoint', at: now });
    } else {
      s = {
        id: newId(),
        taskId,
        taskIds: [taskId],
        conversationId: o.conversationId,
        projectId: o.projectId,
        title: o.title,
        workflow: null,
        stage: 'understand',
        status: 'active',
        stages: [{ stage: 'understand', note: null, at: now }],
        agents: [],
        findings: [],
        snapshots: [],
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      };
    }
    const saved = this.write(s);
    this.db.prepare('INSERT OR REPLACE INTO engineering_tasks (task_id, session_id) VALUES (?, ?)').run(taskId, s.id);
    this.logger.info('task', resume ? 'engineering.resumed' : 'engineering.started', `${resume ? 'Resumed' : 'Started'} engineering session: ${s.title}`, null, taskId);
    return saved;
  }

  /** Record a stage change (and optionally the workflow); every call is a checkpoint. */
  setStage(taskId: string, o: { stage: EngineeringStage; workflow?: EngineeringWorkflow; note?: string }): EngineeringSession {
    const s = this.forTask(taskId);
    if (!s) throw new FridayError('validation', 'This task is not an Engineering Mode task. Start it with /friday-mode.');
    return this.mutate(s.id, (x) => {
      x.stage = o.stage;
      if (o.workflow) x.workflow = o.workflow;
      x.stages.push({ stage: o.stage, note: o.note?.trim() || null, at: nowIso() });
    });
  }

  addAgents(sessionId: string, agents: EngineeringAgent[]): void {
    this.mutate(sessionId, (s) => void s.agents.push(...agents));
  }

  updateAgent(sessionId: string, agentId: string, patch: Partial<EngineeringAgent>): void {
    this.mutate(sessionId, (s) => {
      const a = s.agents.find((x) => x.id === agentId);
      if (a) Object.assign(a, patch);
    });
  }

  addFindings(sessionId: string, findings: Array<Omit<EngineeringFinding, 'id'>>): void {
    if (!findings.length) return;
    this.mutate(sessionId, (s) => void s.findings.push(...findings.map((f) => ({ ...f, id: newId() }))));
  }

  /** The engine calls this when a task ends. */
  taskFinished(taskId: string, status: 'completed' | 'failed' | 'cancelled'): void {
    const s = this.forTask(taskId);
    if (!s || s.taskId !== taskId) return;
    this.mutate(s.id, (x) => {
      x.status = status as EngineeringStatus;
      x.finishedAt = nowIso();
    });
  }

  /**
   * Called by the file tools before they change a path. The first change of each path in a
   * session saves its original (or records that it did not exist).
   */
  async beforeFileChange(taskId: string | null, filePath: string): Promise<void> {
    const s = this.forTask(taskId);
    if (!s || s.snapshots.some((x) => x.path === filePath)) return;
    const st = await fs.lstat(filePath).catch(() => null);
    let snapshotFile: string | null = null;
    let note: string | null = null;
    if (st?.isFile()) {
      if (st.size <= MAX_SNAPSHOT_BYTES) {
        const dir = this.dir(s.id);
        await fs.mkdir(dir, { recursive: true });
        snapshotFile = path.join(dir, `${s.snapshots.length + 1}.orig`);
        await fs.copyFile(filePath, snapshotFile);
      } else note = 'Too large to keep a copy';
    } else if (st?.isDirectory()) note = 'Directory: not copied (deleted folders are in FRIDAY’s trash)';
    else if (st) note = 'Not a regular file: not copied';
    this.mutate(s.id, (x) => void x.snapshots.push({ path: filePath, existed: !!st, snapshotFile, note, at: nowIso(), restoredAt: null }));
  }

  /**
   * Put every file the session changed back the way it was. Files the session created are moved
   * to FRIDAY's trash, not deleted. Only paths inside authorized directories are touched.
   */
  async rollback(sessionId: string): Promise<RollbackResult> {
    const s = this.get(sessionId);
    if (s.status === 'active') throw new FridayError('conflict', 'Stop the session before rolling it back.');
    const out: RollbackResult = { restored: [], removed: [], skipped: [] };
    const trash = path.join(this.paths.exports, 'trash', `rollback-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    for (const snap of [...s.snapshots].reverse()) {
      if (snap.restoredAt) continue;
      if (!this.pathGuard.isAuthorized(snap.path)) {
        out.skipped.push({ path: snap.path, reason: 'outside the authorized directories' });
        continue;
      }
      try {
        if (snap.existed && snap.snapshotFile) {
          await fs.mkdir(path.dirname(snap.path), { recursive: true });
          await fs.copyFile(snap.snapshotFile, snap.path);
          out.restored.push(snap.path);
        } else if (!snap.existed) {
          if (await fs.lstat(snap.path).catch(() => null)) {
            await fs.mkdir(trash, { recursive: true });
            const dest = path.join(trash, `${out.removed.length + 1}-${path.basename(snap.path)}`);
            await fs.rename(snap.path, dest);
            out.removed.push({ path: snap.path, trashedTo: dest });
          }
        } else {
          out.skipped.push({ path: snap.path, reason: snap.note ?? 'no copy of the original' });
          continue;
        }
        snap.restoredAt = nowIso();
      } catch (err) {
        out.skipped.push({ path: snap.path, reason: (err as Error).message });
      }
    }
    const updated = this.mutate(sessionId, (x) => {
      x.snapshots = s.snapshots;
      x.stages.push({ stage: x.stage, note: `Rolled back: ${out.restored.length} restored, ${out.removed.length} removed, ${out.skipped.length} skipped`, at: nowIso() });
    });
    for (const p of out.restored) this.tasks.recordFileChange(updated.taskId, p, 'modified', 'rolled back to the original');
    for (const r of out.removed) this.tasks.recordFileChange(updated.taskId, r.path, 'deleted', `rolled back (created by the session); moved to ${r.trashedTo}`);
    this.logger.warn('file', 'engineering.rollback', `Rolled back engineering session "${s.title}"`, { restored: out.restored.length, removed: out.removed.length, skipped: out.skipped.length }, updated.taskId);
    return out;
  }

  detail(sessionId: string): EngineeringDetail {
    const session = this.get(sessionId);
    const tasks = session.taskIds
      .map((id) => {
        try {
          return this.tasks.get(id);
        } catch {
          return null; // deleted with its conversation
        }
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    const tools: ToolExecution[] = [];
    const fileChanges: FileChange[] = [];
    for (const t of tasks) {
      tools.push(...this.tasks.tools(t.id));
      fileChanges.push(...this.tasks.fileChanges(t.id));
    }
    const approvals = tasks.flatMap((t) => this.tasks.approvals({ taskId: t.id }));
    const verification = tools.map(verificationFrom).filter((v): v is VerificationEntry => !!v);
    return { session, tasks, tools, fileChanges, approvals, verification };
  }

  /** The checkpoint handed to the model when the user resumes a session. */
  resumeBrief(sessionId: string): string {
    const d = this.detail(sessionId);
    const s = d.session;
    const plan = d.tasks.at(-1)?.plan ?? [];
    const lines = [
      `Resume engineering session "${s.title}" from its last checkpoint. Do not redo finished work; re-read files before editing them again.`,
      `Workflow: ${s.workflow ?? 'not chosen yet'} · last stage: ${s.stage} · status when stopped: ${s.status}.`,
    ];
    if (plan.length) lines.push('Plan:', ...plan.map((p, i) => `${i + 1}. [${p.status}] ${p.title}`));
    const changed = [...new Set(d.fileChanges.map((c) => c.path))];
    if (changed.length) lines.push(`Files already changed: ${changed.slice(0, 30).join(', ')}`);
    const agents = s.agents.filter((a) => a.status === 'done');
    if (agents.length) lines.push('Agent results so far:', ...agents.slice(-6).map((a) => `- ${a.role}: ${(a.summary ?? '').replace(/\s+/g, ' ').slice(0, 400)}`));
    if (s.findings.length) lines.push('Open findings:', ...s.findings.slice(-10).map((f) => `- [${f.severity}] ${f.title}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}`));
    if (d.verification.length) lines.push('Checks run:', ...d.verification.slice(-8).map((v) => `- ${v.command} → ${v.status}${v.exitCode !== null ? ` (exit ${v.exitCode})` : ''}`));
    return lines.join('\n');
  }

  /** Engineering section of the task's final report (facts from FRIDAY's records). */
  reportSection(taskId: string): string | null {
    const s = this.forTask(taskId);
    if (!s) return null;
    const d = this.detail(s.id);
    const lines = ['### Engineering', '', `Workflow: **${s.workflow ?? 'not recorded'}** · stage reached: **${s.stage}**`];
    if (s.agents.length) {
      lines.push('', 'Agents:');
      const batches = [...new Set(s.agents.map((a) => a.batch))];
      for (const b of batches) {
        const group = s.agents.filter((a) => a.batch === b);
        lines.push(`- ${group.map((a) => `${a.role} (${a.status})`).join(', ')} — ${group[0]!.parallel ? 'ran in parallel' : 'ran one after another'}`);
      }
    }
    lines.push('', 'Verification (from recorded commands):');
    if (!d.verification.length) lines.push('- No test, build, lint or typecheck command was run — results are **not verified**.');
    for (const v of d.verification) lines.push(`- ${v.status === 'verified' ? '✅ Verified' : v.status === 'failed' ? '❌ Failed' : '⚠️ Not run'}: \`${v.command}\`${v.exitCode !== null ? ` (exit ${v.exitCode})` : ''}`);
    if (s.findings.length) lines.push('', `Review findings: ${s.findings.length} (${['critical', 'high', 'medium', 'low', 'info'].map((sev) => `${s.findings.filter((f) => f.severity === sev).length} ${sev}`).filter((x) => !x.startsWith('0 ')).join(', ')})`);
    const restorable = s.snapshots.filter((x) => !x.restoredAt && (x.snapshotFile || !x.existed)).length;
    if (s.snapshots.length) lines.push('', `Checkpoint: originals of ${restorable} changed file(s) are kept; the session can be rolled back from the Engineering screen.`);
    return lines.join('\n');
  }
}
