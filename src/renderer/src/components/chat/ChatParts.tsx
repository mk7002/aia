import { skillDisplayName } from '@shared/engineering';
import { copyText } from '../../lib/clipboard';
import { useState } from 'react';
import { Brain, Check, CheckCircle2, Circle, CircleDashed, Clock, Copy, ExternalLink, FileText, Globe, Loader2, RotateCcw, ShieldAlert, ShieldCheck, Terminal, Wand2, Wrench, XCircle } from 'lucide-react';
import type { AgentPhase, Approval, MemoryRef, Message, PlanStep, Task, ToolActivity, WebSource } from '@shared/types';
import { Markdown } from '../Markdown';
import { Badge, Button, Collapsible, cx, ErrorBanner, IconButton } from '../ui';
import { clockTime, PHASE_LABEL, riskTone } from '../../lib/format';
import { call } from '../../lib/api';
import { useApp } from '../../state/store';

/** The loaded chip's name, shown wherever the assistant speaks. */
export const assistantName = (): string => (useApp.getState().info?.chip.name ?? 'FRIDAY').toUpperCase();

// ---------------------------------------------------------------- tool activity

const toolIcon = (tool: string) => {
  if (tool === 'run_command' || tool.startsWith('git_')) return Terminal;
  if (/file|path/.test(tool)) return FileText;
  if (tool.startsWith('memory') || tool.includes('note')) return Brain;
  if (tool.startsWith('web')) return Globe;
  return Wrench;
};

function ToolStatusIcon({ status }: { status: ToolActivity['status'] }) {
  switch (status) {
    case 'running':
    case 'pending':
      return <Loader2 className="size-3.5 animate-spin text-accent" />;
    case 'awaiting_approval':
      return <ShieldAlert className="size-3.5 text-warning" />;
    case 'succeeded':
      return <CheckCircle2 className="size-3.5 text-success" />;
    case 'failed':
      return <XCircle className="size-3.5 text-danger" />;
    case 'denied':
      return <ShieldAlert className="size-3.5 text-danger" />;
    case 'cancelled':
      return <CircleDashed className="size-3.5 text-faint" />;
  }
}

export function ToolActivityList({ tools, live }: { tools: ToolActivity[]; live?: boolean }) {
  if (!tools.length) return null;
  const failed = tools.filter((t) => t.status === 'failed' || t.status === 'denied').length;
  const body = (
    <ul className="space-y-1">
      {tools.map((t, i) => {
        const Icon = toolIcon(t.tool);
        return (
          <li key={t.id || i} className={cx('anim-rise overflow-hidden rounded-lg border border-line bg-surface-2', (t.status === 'running' || t.status === 'pending') && 'shimmer border-accent/30')}>
            <Collapsible
              title={
                <span className="flex min-w-0 items-center gap-2 py-1.5 pr-2">
                  <ToolStatusIcon status={t.status} />
                  <Icon className="size-3.5 shrink-0 text-faint" />
                  <span className="font-mono text-[0.92em] text-fg">{t.tool}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[0.88em] text-muted">{t.summary}</span>
                  {t.risk !== 'read' && <Badge tone={riskTone(t.risk)}>{t.risk}</Badge>}
                </span>
              }
            >
              <div className="border-t border-line px-3 py-2">
                {t.error && <p className="mb-1.5 text-[0.85em] text-danger">{t.error}</p>}
                {t.output ? <pre className="max-h-72 overflow-auto rounded-md bg-code p-2.5 font-mono text-[0.78em] leading-relaxed text-[#c3ccdb] whitespace-pre-wrap">{t.output}</pre> : <p className="text-[0.82em] text-faint">{t.status === 'running' ? 'Running…' : 'No output recorded.'}</p>}
              </div>
            </Collapsible>
          </li>
        );
      })}
    </ul>
  );
  if (live) return <div className="space-y-1">{body}</div>;
  return (
    <div className="rounded-lg">
      <Collapsible
        title={
          <span className="flex items-center gap-2">
            <Wrench className="size-3.5" />
            {tools.length} tool call{tools.length > 1 ? 's' : ''}
            {failed > 0 && <Badge tone="danger">{failed} failed/denied</Badge>}
          </span>
        }
      >
        {body}
      </Collapsible>
    </div>
  );
}

// ---------------------------------------------------------------- plan / task

const stepIcon = (s: PlanStep['status']) => {
  switch (s) {
    case 'done':
      return <CheckCircle2 className="size-3.5 text-success" />;
    case 'in_progress':
      return <Loader2 className="size-3.5 animate-spin text-accent" />;
    case 'failed':
      return <XCircle className="size-3.5 text-danger" />;
    case 'skipped':
      return <CircleDashed className="size-3.5 text-faint" />;
    default:
      return <Circle className="size-3.5 text-faint" />;
  }
};

export function TaskProgress({ task }: { task: Task }) {
  if (!task.plan.length) return null;
  return (
    <div className="rounded-xl border border-line bg-surface-2 p-3.5" data-testid="task-progress">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[0.88em] font-medium text-fg">{task.title}</span>
        <span className="text-[0.78em] text-muted">{Math.round(task.progress * 100)}%</span>
      </div>
      <div className="mb-3 h-1 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full bg-accent transition-[width] duration-500" style={{ width: `${Math.round(task.progress * 100)}%` }} />
      </div>
      <ol className="space-y-1">
        {task.plan.map((s) => (
          <li key={s.id} className="flex items-start gap-2 text-[0.86em]">
            <span className="mt-0.5">{stepIcon(s.status)}</span>
            <span className={cx(s.status === 'done' ? 'text-muted' : 'text-fg')}>
              {s.title}
              {s.note && <span className="text-faint"> — {s.note}</span>}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---------------------------------------------------------------- approvals

export function ApprovalCard({ approval, onResolve }: { approval: Approval; onResolve: (approved: boolean, always?: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState<'approve' | 'always' | 'deny' | null>(null);
  const extra = approval.input as { preview?: string; alwaysAllow?: string; alwaysAllowFolder?: string } | null;
  const preview = extra?.preview;
  const act = async (approved: boolean, always = false) => {
    setBusy(always ? 'always' : approved ? 'approve' : 'deny');
    try {
      await onResolve(approved, always);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="approval-pulse rounded-xl border border-warning/40 bg-warning/[0.06] p-4 anim-rise" role="alertdialog" aria-label="Approval required" data-testid="approval-card">
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-fg">Approval required</span>
            <Badge tone={riskTone(approval.risk)}>{approval.risk}</Badge>
            <span className="font-mono text-[0.8em] text-faint">{approval.tool}</span>
          </div>
          <p className="mt-1.5 font-mono text-[0.88em] text-fg break-all">{approval.summary}</p>
          <p className="mt-1 text-[0.85em] text-muted">{approval.reason}</p>
          {preview && (
            <div className="mt-2">
              <Collapsible title="Preview changes" defaultOpen>
                <pre className="max-h-64 overflow-auto rounded-md bg-code p-2.5 font-mono text-[0.78em] leading-relaxed whitespace-pre text-[#c3ccdb]">
                  {preview.split('\n').map((l, i) => (
                    <span key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'text-emerald-300' : l.startsWith('-') && !l.startsWith('---') ? 'text-rose-300' : undefined}>
                      {l}
                      {'\n'}
                    </span>
                  ))}
                </pre>
              </Collapsible>
            </div>
          )}
          <div className="mt-3 flex gap-2">
            <Button variant="primary" size="sm" icon={<ShieldCheck className="size-3.5" />} loading={busy === 'approve'} disabled={!!busy} onClick={() => void act(true)}>
              Approve
            </Button>
            {extra?.alwaysAllow && (
              <Button
                size="sm"
                loading={busy === 'always'}
                disabled={!!busy}
                onClick={() => void act(true, true)}
                title={`Approve, and from now on run "${extra.alwaysAllow}" in ${extra.alwaysAllowFolder ?? 'this folder'} without asking. Undo in Settings → Permissions.`}
              >
                Always allow
              </Button>
            )}
            <Button variant="danger" size="sm" loading={busy === 'deny'} disabled={!!busy} onClick={() => void act(false)}>
              Deny
            </Button>
          </div>
          {extra?.alwaysAllow && (
            <p className="mt-2 text-[0.76em] text-faint" data-testid="always-allow-hint">
              Always allow covers <span className="font-mono text-muted">{extra.alwaysAllow}</span> in{' '}
              <span className="font-mono text-muted">{(extra.alwaysAllowFolder ?? '').replace(/^\/Users\/[^/]+/, '~')}</span> and its subfolders.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- phase indicator

export function PhaseIndicator({ phase, detail, startedAt }: { phase: AgentPhase; detail?: string; startedAt: number }) {
  const secs = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  const tone = phase === 'waiting_approval' ? 'text-warning' : phase === 'error' ? 'text-danger' : 'text-accent';
  return (
    <div className="flex items-center gap-2 text-[0.85em]" role="status" aria-live="polite" data-testid="phase-indicator">
      <span className="flex gap-1">
        {[0, 1, 2].map((i) => (
          <span key={i} className={cx('size-1.5 rounded-full bg-current pulse-dot', tone)} style={{ animationDelay: `${i * 160}ms` }} />
        ))}
      </span>
      <span className={tone}>{PHASE_LABEL[phase]}</span>
      {detail && <span className="truncate text-muted">· {detail}</span>}
      <span className="ml-auto flex items-center gap-1 text-faint">
        <Clock className="size-3" />
        {secs}s
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- sources & memory refs

export function Sources({ sources }: { sources: WebSource[] }) {
  if (!sources.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {sources.map((s) => (
        <button type="button" key={s.url} onClick={() => void call('app:openExternal', { url: s.url })} className="inline-flex max-w-xs items-center gap-1 rounded-md border border-line bg-surface-2 px-2 py-1 text-[0.78em] text-muted hover:text-fg" title={`${s.url} · retrieved ${s.retrievedAt}`}>
          <ExternalLink className="size-3 shrink-0" />
          <span className="truncate">{s.title || s.url}</span>
        </button>
      ))}
    </div>
  );
}

export function MemoryRefs({ refs }: { refs: MemoryRef[] }) {
  if (!refs.length) return null;
  return (
    <Collapsible title={<span className="flex items-center gap-1.5"><Brain className="size-3.5" />Used {refs.length} memory item{refs.length > 1 ? 's' : ''}</span>}>
      <ul className="space-y-0.5 text-[0.8em] text-muted">
        {refs.map((r) => (
          <li key={r.id} className="truncate">
            <span className="font-mono text-faint">{r.source}</span> — {r.title}
          </li>
        ))}
      </ul>
    </Collapsible>
  );
}

// ---------------------------------------------------------------- messages

export function MessageView({ message, onRetry, isLast }: { message: Message; onRetry?: () => void; isLast: boolean }) {
  const [copied, setCopied] = useState(false);
  if (message.role === 'user') {
    return (
      <div className="flex justify-end anim-rise">
        <div className="max-w-[80%] rounded-2xl rounded-br-md border border-accent/25 bg-accent/[0.08] px-4 py-2.5">
          {message.skills && message.skills.length > 0 && (
            <div className="mb-1.5 flex flex-wrap gap-1" data-testid="message-skills">
              {message.skills.map((s) => (
                <span key={s.id} className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-[0.72em] font-medium text-accent">
                  <Wand2 className="size-3" />
                  {skillDisplayName(s.id, s.name, assistantName())}
                </span>
              ))}
            </div>
          )}
          <p className="whitespace-pre-wrap text-fg">{message.text}</p>
          <p className="mt-1 text-right text-[0.72em] text-faint">{clockTime(message.createdAt)}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="group anim-rise border-l-2 border-accent/25 pl-4" data-testid="assistant-message">
      <div className="mb-1.5 flex items-center gap-2 text-[0.78em] text-faint">
        <span className="font-semibold tracking-widest text-accent">{assistantName()}</span>
        <span>{clockTime(message.createdAt)}</span>
        {message.usage && message.usage.outputTokens > 0 && <span>· {message.usage.inputTokens.toLocaleString()} in / {message.usage.outputTokens.toLocaleString()} out tokens</span>}
        {message.status === 'cancelled' && <Badge>stopped</Badge>}
        <span className="ml-auto flex opacity-0 transition-opacity group-hover:opacity-100">
          {message.text && (
            <IconButton
              label="Copy response"
              onClick={() => {
                copyText(message.text)
                  .then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                  })
                  .catch(() => undefined);
              }}
            >
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
            </IconButton>
          )}
          {isLast && onRetry && (
            <IconButton label="Retry" onClick={onRetry}>
              <RotateCcw className="size-3.5" />
            </IconButton>
          )}
        </span>
      </div>
      <div className="space-y-2.5">
        {message.tools && message.tools.length > 0 && <ToolActivityList tools={message.tools} />}
        {message.text && <Markdown text={message.text} />}
        {message.error && <ErrorBanner error={message.error} onRetry={isLast ? onRetry : undefined} />}
        {message.sources && <Sources sources={message.sources} />}
        {message.memoryRefs && message.memoryRefs.length > 0 && <MemoryRefs refs={message.memoryRefs} />}
      </div>
    </div>
  );
}
