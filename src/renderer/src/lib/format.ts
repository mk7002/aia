import type { AgentPhase, RiskLevel, TaskStatus } from '@shared/types';

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—';
  const diff = Date.now() - new Date(iso).getTime();
  const s = Math.round(diff / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: d > 300 ? 'numeric' : undefined });
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function duration(start: string | null, end: string | null): string {
  if (!start) return '—';
  const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export const PHASE_LABEL: Record<AgentPhase, string> = {
  idle: 'Idle',
  searching_memory: 'Searching memory',
  thinking: 'Thinking',
  calling_model: 'Calling Claude',
  streaming: 'Responding',
  running_tool: 'Running tool',
  waiting_approval: 'Waiting for your approval',
  finished: 'Finished',
  error: 'Error',
  cancelled: 'Stopped',
};

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  pending: 'Pending',
  running: 'Running',
  awaiting_approval: 'Awaiting approval',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
};

export function taskTone(s: TaskStatus): 'accent' | 'success' | 'warning' | 'danger' | 'neutral' {
  switch (s) {
    case 'running':
    case 'pending':
      return 'accent';
    case 'awaiting_approval':
      return 'warning';
    case 'completed':
      return 'success';
    case 'failed':
    case 'interrupted':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function riskTone(r: RiskLevel): 'neutral' | 'accent' | 'warning' | 'danger' {
  if (r === 'read') return 'neutral';
  if (r === 'write' || r === 'execute') return 'accent';
  if (r === 'high' || r === 'external') return 'warning';
  return 'danger';
}
