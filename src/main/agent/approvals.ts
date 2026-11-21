import type { AgentEvent, Approval } from '@shared/types';
import { CancelledError, FridayError } from '../core/errors';
import type { Logger } from '../core/logger';
import type { TaskRepo } from '../db/repos';
import type { RememberOption } from '../tools/types';

interface Pending {
  approval: Approval;
  resolve: (approved: boolean) => void;
  reject: (err: unknown) => void;
  runId: string;
  remember?: RememberOption;
}

/**
 * Human-in-the-loop approvals. Each request is persisted (so the Activity/Tasks
 * screens can show it) and blocks the tool call until the user decides, the run is
 * cancelled, or the app restarts (pending approvals then expire).
 */
export class ApprovalService {
  private pending = new Map<string, Pending>();

  constructor(
    private readonly tasks: TaskRepo,
    private readonly logger: Logger,
    private readonly emit: (e: AgentEvent) => void,
  ) {}

  request(runId: string, req: Omit<Approval, 'id' | 'status' | 'createdAt' | 'resolvedAt'>, signal: AbortSignal, remember?: RememberOption): Promise<boolean> {
    if (signal.aborted) return Promise.reject(new CancelledError());
    const approval = this.tasks.createApproval(req);
    if (req.taskId) this.tasks.update(req.taskId, { status: 'awaiting_approval' });
    this.emit({ type: 'approval_requested', runId, conversationId: req.conversationId ?? '', approval });
    if (req.taskId) this.emit({ type: 'task_updated', runId, conversationId: req.conversationId ?? '', task: this.tasks.get(req.taskId) });
    return new Promise<boolean>((resolve, reject) => {
      const onAbort = () => {
        if (!this.pending.has(approval.id)) return;
        this.pending.delete(approval.id);
        try {
          const expired = this.tasks.resolveApproval(approval.id, 'expired');
          this.emit({ type: 'approval_resolved', runId, conversationId: req.conversationId ?? '', approval: expired });
        } catch {
          /* already resolved */
        }
        reject(new CancelledError('Cancelled while waiting for approval'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.pending.set(approval.id, {
        approval,
        runId,
        remember,
        resolve: (v) => {
          signal.removeEventListener('abort', onAbort);
          resolve(v);
        },
        reject,
      });
    });
  }

  /** `always`: also save the approval's "Always allow" rule (ignored if it had none). */
  resolve(id: string, approved: boolean, always = false): Approval {
    const p = this.pending.get(id);
    if (!p) {
      const existing = this.tasks.getApproval(id);
      if (existing.status !== 'pending') throw new FridayError('conflict', `This approval is already ${existing.status}.`);
      // Pending in the DB but not in memory: it belongs to a run that no longer exists.
      return this.tasks.resolveApproval(id, 'expired');
    }
    this.pending.delete(id);
    const resolved = this.tasks.resolveApproval(id, approved ? 'approved' : 'denied');
    if (approved && always && p.remember) {
      p.remember.save();
      this.logger.info('approval', 'approval.always', `Always allow: ${p.remember.label}`, { tool: resolved.tool }, resolved.taskId);
    }
    if (resolved.taskId) {
      const task = this.tasks.get(resolved.taskId);
      if (task.status === 'awaiting_approval') this.tasks.update(resolved.taskId, { status: 'running' });
      this.emit({ type: 'task_updated', runId: p.runId, conversationId: resolved.conversationId ?? '', task: this.tasks.get(resolved.taskId) });
    }
    this.logger.info('approval', approved ? 'approval.approved' : 'approval.denied', `${approved ? 'Approved' : 'Denied'}: ${resolved.summary}`, { tool: resolved.tool, risk: resolved.risk }, resolved.taskId);
    this.emit({ type: 'approval_resolved', runId: p.runId, conversationId: resolved.conversationId ?? '', approval: resolved });
    p.resolve(approved);
    return resolved;
  }

  pendingCount(): number {
    return this.pending.size;
  }
}
