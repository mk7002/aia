import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, Download, FolderGit2, KeyRound, Paperclip, Pencil, Square, Trash2, X } from 'lucide-react';
import type { Project } from '@shared/types';
import { useApp } from '../state/store';
import { call, errorInfo } from '../lib/api';
import { ApprovalCard, assistantName, MessageView, PhaseIndicator, TaskProgress, ToolActivityList } from '../components/chat/ChatParts';
import { Markdown } from '../components/Markdown';
import { Button, EmptyState, ErrorBanner, IconButton, Input, Kbd, Modal, Select } from '../components/ui';
import { compact } from './UsageScreen';
import type { TokenTotals } from '@shared/types';

const EXAMPLES = [
  'Create a Flutter application for reading English stories, with vocabulary and reading history.',
  'Analyze this SDK and identify differences between Android and iOS.',
  'Find why the latest build is failing.',
  'Search my previous conversations for the solution to this issue.',
  'Create a TypeScript project and run its tests.',
  'Summarize today’s work.',
];

function Composer({ conversationId, running, runId }: { conversationId: string; running: boolean; runId?: string }) {
  const { sendMessage, stop, toast, provider, navigate } = useApp();
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, [conversationId]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [text]);

  const submit = async () => {
    const t = text.trim();
    if (!t || running || sending) return;
    setSending(true);
    try {
      await sendMessage(conversationId, t, attachments.length ? attachments : undefined);
      setText('');
      setAttachments([]);
    } catch (err) {
      toast(errorInfo(err).message, 'error');
    } finally {
      setSending(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="border-t border-line bg-bg/80 px-8 pb-5 pt-3 backdrop-blur">
      <div className="mx-auto max-w-3xl">
        {provider && !provider.configured && (
          <div className="mb-2 flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/[0.06] px-3 py-2 text-[0.86em] text-muted">
            <KeyRound className="size-4 text-warning" />
            {provider.provider === 'claude-code' ? (provider.claudeCode?.message ?? 'Claude Code is not set up.') : 'Chat needs an Anthropic API key, or switch to your Claude subscription via Claude Code.'} Memory, projects, tasks and settings work without it.
            <Button size="sm" className="ml-auto" onClick={() => navigate({ name: 'settings', section: 'ai' })}>
              Configure
            </Button>
          </div>
        )}
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {attachments.map((a) => (
              <span key={a} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-[0.78em] text-muted">
                {a.split('/').pop()}
                <button type="button" aria-label={`Remove ${a}`} onClick={() => setAttachments(attachments.filter((x) => x !== a))}>
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2 rounded-2xl border border-line-strong bg-surface p-2 focus-within:border-accent/60 focus-within:accent-glow transition-shadow">
          <IconButton
            label="Attach files"
            onClick={async () => {
              const files = await call('app:selectFiles');
              setAttachments(Array.from(new Set([...attachments, ...files])).slice(0, 10));
            }}
          >
            <Paperclip className="size-4" />
          </IconButton>
          <textarea
            ref={ref}
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            placeholder={`Ask ${assistantName()} to build, debug, analyze or remember something…`}
            aria-label="Message FRIDAY"
            className="max-h-[260px] min-h-[36px] flex-1 resize-none bg-transparent px-1 py-2 text-fg placeholder:text-faint focus:outline-none focus-visible:outline-none"
          />
          {running ? (
            <button type="button" onClick={() => void stop(runId)} aria-label="Stop generation" title="Stop (⌘.)" className="grid size-9 place-items-center rounded-xl border border-danger/40 bg-danger/15 text-danger hover:bg-danger/25">
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button type="button" onClick={() => void submit()} disabled={!text.trim() || sending} aria-label="Send message" className="grid size-9 place-items-center rounded-xl bg-accent text-accent-contrast hover:bg-accent-strong disabled:opacity-40">
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
        <p className="mt-1.5 text-center text-[0.74em] text-faint">
          <Kbd>Enter</Kbd> send · <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> new line · <Kbd>⌘.</Kbd> stop · Actions that change your system ask for approval
        </p>
      </div>
    </div>
  );
}

export function ChatScreen({ conversationId }: { conversationId: string | null }) {
  const { conversations, messages, live, runErrors, approvals, resolveApproval, retry, newConversation, loadMessages, refreshConversations, toast, navigate } = useApp();
  const [projects, setProjects] = useState<Project[]>([]);
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const conversation = conversations.find((c) => c.id === conversationId) ?? null;
  const list = conversationId ? (messages[conversationId] ?? []) : [];
  const run = conversationId ? live[conversationId] : undefined;
  const runError = conversationId ? runErrors[conversationId] : undefined;
  const myApprovals = useMemo(() => approvals.filter((a) => a.conversationId === conversationId), [approvals, conversationId]);
  const [, forceTick] = useState(0);
  const [convUsage, setConvUsage] = useState<TokenTotals | null>(null);
  const lastMessageId = list[list.length - 1]?.id;
  useEffect(() => {
    if (!conversationId) return;
    void call('usage:conversation', { conversationId }).then(setConvUsage).catch(() => setConvUsage(null));
  }, [conversationId, lastMessageId]);

  useEffect(() => {
    void call('projects:list').then(setProjects).catch(() => setProjects([]));
  }, [conversationId]);
  useEffect(() => {
    if (conversationId && !messages[conversationId]) void loadMessages(conversationId);
  }, [conversationId, messages, loadMessages]);
  useEffect(() => {
    if (!run) return;
    const t = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [run]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 240;
    if (nearBottom) el.scrollTo({ top: el.scrollHeight });
  }, [list.length, run?.text, run?.tools.length, myApprovals.length]);

  if (!conversationId || !conversation) {
    return (
      <div className="flex h-full flex-col">
        <div className="drag h-14 shrink-0" />
        <EmptyState
          icon={<span className="block size-6 text-center text-xl font-bold leading-6">F</span>}
          title="Good to see you. What are we working on?"
          action={
            <Button variant="primary" onClick={() => void newConversation()}>
              Start a conversation
            </Button>
          }
        >
          FRIDAY can build projects, run tests, debug failures, compare SDKs, and remember what matters — with every action logged and risky ones approved by you.
        </EmptyState>
      </div>
    );
  }

  const lastAssistant = [...list].reverse().find((m) => m.role === 'assistant');
  const canRetry = !run && !!lastAssistant && lastAssistant.status !== 'complete';

  return (
    <div className="flex h-full flex-col">
      <header className="drag flex h-14 shrink-0 items-center gap-3 border-b border-line px-6">
        {renaming ? (
          <form
            className="no-drag flex items-center gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              await call('chat:renameConversation', { id: conversation.id, title: title.trim() || conversation.title });
              setRenaming(false);
              await refreshConversations();
            }}
          >
            <Input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} className="h-8 w-80" aria-label="Conversation title" />
            <Button size="sm" type="submit">
              Save
            </Button>
          </form>
        ) : (
          <h2 className="no-drag min-w-0 truncate font-medium text-fg">{conversation.title}</h2>
        )}
        <div className="no-drag ml-auto flex items-center gap-1.5">
          {convUsage && convUsage.calls > 0 && (
            <button
              type="button"
              onClick={() => useApp.getState().navigate({ name: 'usage' })}
              className="mr-1 rounded-md border border-line px-2 py-1 text-[0.76em] tabular-nums text-muted hover:text-fg"
              title={`${convUsage.inputTokens.toLocaleString()} input · ${convUsage.outputTokens.toLocaleString()} output · ${convUsage.cacheReadTokens.toLocaleString()} cached · ${convUsage.calls} calls`}
              data-testid="conversation-usage"
            >
              {compact(convUsage.inputTokens + convUsage.outputTokens)} tokens
            </button>
          )}
          <FolderGit2 className="size-4 text-faint" />
          <Select
            aria-label="Project context"
            value={conversation.projectId ?? ''}
            className="h-8 w-48 text-[0.86em]"
            onChange={async (e) => {
              const projectId = e.target.value || null;
              const updated = await call('chat:setProject', { id: conversation.id, projectId });
              useApp.setState((s) => ({ conversations: s.conversations.map((c) => (c.id === updated.id ? updated : c)) }));
            }}
          >
            <option value="">No project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <IconButton
            label="Rename"
            onClick={() => {
              setTitle(conversation.title);
              setRenaming(true);
            }}
          >
            <Pencil className="size-4" />
          </IconButton>
          <IconButton
            label="Export as Markdown"
            onClick={async () => {
              const r = await call('chat:exportConversation', { id: conversation.id, format: 'markdown' });
              toast(`Exported to ${r.path}`, 'success');
            }}
          >
            <Download className="size-4" />
          </IconButton>
          <IconButton label="Delete conversation" onClick={() => setConfirmDelete(true)} disabled={!!run}>
            <Trash2 className="size-4" />
          </IconButton>
        </div>
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-8 py-8">
          {list.length === 0 && !run && (
            <div className="py-6">
              <p className="mb-4 text-muted">Try one of these, or describe what you need:</p>
              <div className="grid grid-cols-2 gap-2">
                {EXAMPLES.map((ex) => (
                  <button
                    type="button"
                    key={ex}
                    className="rounded-xl border border-line bg-surface p-3 text-left text-[0.88em] text-muted hover:border-accent/40 hover:text-fg"
                    onClick={() => {
                      const el = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message FRIDAY"]');
                      if (el) {
                        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
                        setter?.call(el, ex);
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.focus();
                      }
                    }}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}
          {list.map((m) => (
            <MessageView key={m.id} message={m} isLast={m.id === lastAssistant?.id} onRetry={canRetry ? () => void retry(conversation.id).catch((e) => toast(errorInfo(e).message, 'error')) : undefined} />
          ))}

          {run && (
            <div className="space-y-3" data-testid="live-run">
              <div className="mb-1.5 flex items-center gap-2 text-[0.78em]">
                <span className="font-semibold tracking-widest text-accent">{assistantName()}</span>
              </div>
              {run.task && <TaskProgress task={run.task} />}
              <ToolActivityList tools={run.tools} live />
              {run.text && <Markdown text={run.text} />}
              {myApprovals.map((a) => (
                <ApprovalCard key={a.id} approval={a} onResolve={(ok) => resolveApproval(a.id, ok).catch((e) => toast(errorInfo(e).message, 'error'))} />
              ))}
              <PhaseIndicator phase={run.phase} detail={run.detail} startedAt={run.startedAt} />
            </div>
          )}

          {runError && !run && !list.some((m) => m.error) && <ErrorBanner error={runError} onRetry={() => void retry(conversation.id)} />}
          {!run && lastAssistant?.taskId && (
            <button type="button" className="text-[0.82em] text-faint hover:text-accent" onClick={() => navigate({ name: 'tasks', taskId: lastAssistant.taskId! })}>
              View task details and execution report →
            </button>
          )}
        </div>
      </div>

      <Composer conversationId={conversation.id} running={!!run} runId={run?.runId} />

      <Modal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete conversation?"
        footer={
          <>
            <Button onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button
              variant="danger"
              onClick={async () => {
                await call('chat:deleteConversation', { id: conversation.id });
                setConfirmDelete(false);
                await refreshConversations();
                navigate({ name: 'chat', conversationId: null });
              }}
            >
              Delete
            </Button>
          </>
        }
      >
        <p className="text-muted">“{conversation.title}” and its messages will be permanently deleted. Tasks and memories created from it are kept.</p>
      </Modal>
    </div>
  );
}
