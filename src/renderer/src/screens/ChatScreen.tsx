import { skillDisplayName } from '@shared/engineering';
import { getDraft, setDraft } from '../lib/drafts';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ai } from '../lib/assistant';
import {
  ArrowUp,
  CalendarCheck,
  Download,
  FolderGit2,
  Mail,
  SpellCheck,
  FileText,
  Languages,
  History,
  KeyRound,
  Paperclip,
  Pencil,
  Square,
  Trash2,
  X,
  Zap,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { Project } from '@shared/types';
import { useApp, useOrbState } from '../state/store';
import { Orb } from '../components/hud/Orb';
import { call, errorInfo } from '../lib/api';
import {
  ApprovalCard,
  assistantName,
  MessageView,
  PhaseIndicator,
  TaskProgress,
  ToolActivityList,
} from '../components/chat/ChatParts';
import { Markdown } from '../components/Markdown';
import { ModelPicker } from '../components/chat/ModelPicker';
import { TitleEditor } from '../components/chat/TitleEditor';
import { SkillChips, SkillPicker, useSkills } from '../components/chat/SkillPicker';
import { Button, EmptyState, ErrorBanner, IconButton, Kbd, Modal, Select } from '../components/ui';
import { compact } from './UsageScreen';
import type { TokenTotals } from '@shared/types';

const EXAMPLES: Array<{ text: string; icon: typeof Mail; tag: string }> = [
  { text: 'Help me plan my day — here’s what I need to get done: ', icon: CalendarCheck, tag: 'Plan' },
  { text: 'Correct the grammar and spelling in this text: ', icon: SpellCheck, tag: 'Write' },
  { text: 'Draft a polite email asking my manager for Friday off.', icon: Mail, tag: 'Email' },
  { text: 'Summarize this document and list the action items: ', icon: FileText, tag: 'Summarize' },
  { text: 'Translate this into Spanish: ', icon: Languages, tag: 'Translate' },
  { text: 'Search my previous conversations for what we decided about this.', icon: History, tag: 'Recall' },
];

function Composer({
  conversationId,
  running,
  runId,
}: {
  conversationId: string;
  running: boolean;
  runId?: string;
}) {
  const { sendMessage, stop, toast, provider, navigate } = useApp();
  const [text, setTextState] = useState(() => getDraft(conversationId));
  // The draft belongs to this conversation: show it again when you come back.
  const setText = (v: string) => {
    setTextState(v);
    setDraft(conversationId, v);
  };
  const [shownFor, setShownFor] = useState(conversationId);
  if (shownFor !== conversationId) {
    setShownFor(conversationId);
    setTextState(getDraft(conversationId));
  }
  const [attachments, setAttachments] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [skillIds, setSkillIds] = useState<string[]>([]);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const skills = useSkills();
  const ref = useRef<HTMLTextAreaElement>(null);
  const closeSkills = (v: boolean) => {
    setSkillsOpen(v);
    if (!v) setTimeout(() => ref.current?.focus(), 0);
  };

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
      const picked = skillIds.map((id) => ({
        id,
        name: skillDisplayName(id, skills.find((s) => s.id === id)?.name ?? id, ai()),
      }));
      await sendMessage(
        conversationId,
        t,
        attachments.length ? attachments : undefined,
        picked.length ? picked : undefined,
      );
      setText('');
      setAttachments([]);
      setSkillIds([]);
    } catch (err) {
      toast(errorInfo(err).message, 'error');
    } finally {
      setSending(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === '/' && !text && !running) {
      e.preventDefault();
      setSkillsOpen(true);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="px-8 pb-5 pt-2">
      <div className="mx-auto max-w-3xl">
        {provider && !provider.configured && (
          <div className="mb-2 flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/[0.06] px-3 py-2 text-[0.86em] text-muted">
            <KeyRound className="size-4 text-warning" />
            {provider.provider === 'claude-code'
              ? (provider.claudeCode?.message ?? 'Claude Code is not set up.')
              : 'Chat needs an Anthropic API key, or switch to your Claude subscription via Claude Code.'}{' '}
            Memory, projects, tasks and settings work without it.
            <Button
              size="sm"
              className="ml-auto"
              onClick={() => navigate({ name: 'settings', section: 'ai' })}
            >
              Configure
            </Button>
          </div>
        )}
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {attachments.map((a) => (
              <span
                key={a}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface-2 px-2 py-1 font-mono text-[0.78em] text-muted"
              >
                {a.split('/').pop()}
                <button
                  type="button"
                  aria-label={`Remove ${a}`}
                  onClick={() => setAttachments(attachments.filter((x) => x !== a))}
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="panel rounded-[22px] p-2 transition-[border-color,box-shadow] focus-within:border-accent/50 focus-within:accent-glow">
          <SkillChips
            skills={skills}
            selected={skillIds}
            onRemove={(id) => setSkillIds(skillIds.filter((x) => x !== id))}
          />
          <textarea
            ref={ref}
            rows={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            placeholder={
              skillIds.length
                ? 'Type or paste the text for the selected skills…'
                : `Ask ${assistantName()} anything — type / to pick skills`
            }
            aria-label={`Message ${ai()}`}
            className="block max-h-[260px] min-h-[36px] w-full resize-none bg-transparent px-2.5 pt-2 pb-1 text-fg placeholder:text-faint focus:outline-none focus-visible:outline-none"
          />
          <div className="flex items-center gap-1">
            <IconButton
              label="Attach files"
              onClick={async () => {
                const files = await call('app:selectFiles');
                setAttachments(Array.from(new Set([...attachments, ...files])).slice(0, 10));
              }}
            >
              <Paperclip className="size-4" />
            </IconButton>
            <SkillPicker
              skills={skills}
              selected={skillIds}
              onChange={setSkillIds}
              open={skillsOpen}
              onOpenChange={closeSkills}
              disabled={running}
            />
            <ModelPicker conversationId={conversationId} disabled={running} />
            <div className="ml-auto">
              {running ? (
                <button
                  type="button"
                  onClick={() => void stop(runId)}
                  aria-label="Stop generation"
                  title="Stop (⌘.)"
                  className="grid size-9 place-items-center rounded-full border border-danger/40 bg-danger/15 text-danger hover:bg-danger/25"
                >
                  <Square className="size-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void submit()}
                  disabled={!text.trim() || sending}
                  aria-label="Send message"
                  className="btn-primary grid size-9 place-items-center rounded-full text-accent-contrast disabled:opacity-40 disabled:shadow-none"
                >
                  <ArrowUp className="size-4" />
                </button>
              )}
            </div>
          </div>
        </div>
        <p className="mt-1.5 text-center text-[0.74em] text-faint">
          <Kbd>Enter</Kbd> send · <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> new line · <Kbd>⌘.</Kbd> stop · Actions
          that change your system ask for approval
        </p>
      </div>
    </div>
  );
}

/** First-class voice control: toggle spoken replies, and stop/replay while speaking. */
function VoiceToggle() {
  const { settings, updateSettings, speaking } = useApp();
  const v = settings?.experience.voice;
  if (!v) return null;
  const on = v.enabled;
  return (
    <IconButton
      label={speaking ? 'Stop speaking' : on ? 'Turn off voice' : 'Speak replies aloud'}
      onClick={() => {
        if (speaking) return void call('voice:stop').catch(() => undefined);
        void updateSettings({ experience: { voice: { enabled: !on } } });
      }}
      className={speaking ? 'text-accent' : on ? 'text-fg' : 'text-faint'}
    >
      {speaking ? (
        <Volume2 className="size-4 animate-pulse" />
      ) : on ? (
        <Volume2 className="size-4" />
      ) : (
        <VolumeX className="size-4" />
      )}
    </IconButton>
  );
}

export function ChatScreen({ conversationId }: { conversationId: string | null }) {
  const {
    conversations,
    messages,
    live,
    runErrors,
    approvals,
    resolveApproval,
    retry,
    newConversation,
    loadMessages,
    refreshConversations,
    toast,
    navigate,
  } = useApp();
  const [projects, setProjects] = useState<Project[]>([]);
  const [renaming, setRenaming] = useState(false);
  useEffect(() => setRenaming(false), [conversationId]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const conversation = conversations.find((c) => c.id === conversationId) ?? null;
  const orb = useOrbState();
  const list = conversationId ? (messages[conversationId] ?? []) : [];
  const run = conversationId ? live[conversationId] : undefined;
  const runError = conversationId ? runErrors[conversationId] : undefined;
  const myApprovals = useMemo(
    () => approvals.filter((a) => a.conversationId === conversationId),
    [approvals, conversationId],
  );
  const [, forceTick] = useState(0);
  const [convUsage, setConvUsage] = useState<TokenTotals | null>(null);
  const lastMessageId = list[list.length - 1]?.id;
  useEffect(() => {
    if (!conversationId) return;
    void call('usage:conversation', { conversationId })
      .then(setConvUsage)
      .catch(() => setConvUsage(null));
  }, [conversationId, lastMessageId]);

  useEffect(() => {
    void call('projects:list')
      .then(setProjects)
      .catch(() => setProjects([]));
  }, [conversationId]);
  useEffect(() => {
    if (conversationId && !messages[conversationId]) void loadMessages(conversationId);
  }, [conversationId, messages, loadMessages]);
  useEffect(() => {
    if (!run) return;
    const t = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [run]);
  // Opening a conversation shows its latest messages. Until you scroll up, the view stays pinned
  // to the bottom while messages load and render (code highlighting, images change their height).
  const pinned = useRef(true);
  useEffect(() => {
    pinned.current = true;
  }, [conversationId]);
  const hasMessages = list.length > 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !hasMessages) return;
    const toBottom = () => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    };
    toBottom();
    const onScroll = () => {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const content = el.firstElementChild;
    const ro = typeof ResizeObserver !== 'undefined' && content ? new ResizeObserver(toBottom) : null;
    if (ro && content) ro.observe(content);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
  }, [conversationId, hasMessages]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 240;
    if (pinned.current || nearBottom) el.scrollTo({ top: el.scrollHeight });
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
          {ai()} can build projects, run tests, debug failures, compare SDKs, and remember what matters — with
          every action logged and risky ones approved by you.
        </EmptyState>
      </div>
    );
  }

  const lastAssistant = [...list].reverse().find((m) => m.role === 'assistant');
  const canRetry = !run && !!lastAssistant && lastAssistant.status !== 'complete';

  return (
    <div className="flex h-full flex-col">
      <header className="drag flex h-14 shrink-0 items-center gap-3 border-b border-line/60 bg-bg/30 px-6 backdrop-blur-xl">
        {renaming ? (
          <TitleEditor
            key={conversation.id}
            conversation={conversation}
            onDone={() => setRenaming(false)}
            className="no-drag w-96"
          />
        ) : (
          <h2 className="no-drag min-w-0">
            <button
              type="button"
              onClick={() => setRenaming(true)}
              title="Click to rename"
              className="block max-w-full truncate rounded-md px-1.5 py-0.5 text-left font-medium text-fg hover:bg-surface-3/60"
            >
              {conversation.title}
            </button>
          </h2>
        )}
        <div className="no-drag ml-auto flex items-center gap-1.5">
          <VoiceToggle />
          {convUsage && convUsage.calls > 0 && (
            <button
              type="button"
              onClick={() => useApp.getState().navigate({ name: 'usage' })}
              className="mr-1 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-line bg-surface-3/50 px-2.5 py-1 text-[0.76em] tabular-nums text-muted hover:border-line-strong hover:text-fg"
              title={`${convUsage.inputTokens.toLocaleString()} input · ${convUsage.outputTokens.toLocaleString()} output · ${convUsage.cacheReadTokens.toLocaleString()} cached · ${convUsage.calls} calls`}
              data-testid="conversation-usage"
            >
              <Zap className="size-3 text-accent" />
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
              useApp.setState((s) => ({
                conversations: s.conversations.map((c) => (c.id === updated.id ? updated : c)),
              }));
            }}
          >
            <option value="">No project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <IconButton label="Rename" onClick={() => setRenaming(true)}>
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
            <div className="anim-rise flex flex-col items-center pt-10">
              <Orb state={orb} size={64} />
              <h2 className="text-gradient mt-5 text-[1.6em] font-semibold tracking-tight">
                What are we working on?
              </h2>
              <p className="mt-1.5 text-[0.9em] text-muted">
                Pick a starting point, or describe what you need.
              </p>
              <div className="mt-8 grid w-full grid-cols-2 gap-3">
                {EXAMPLES.map(({ text: ex, icon: Icon, tag }) => (
                  <button
                    type="button"
                    key={ex}
                    className="panel panel-hover group flex items-start gap-3 rounded-2xl p-3.5 text-left"
                    onClick={() => {
                      const el = document.querySelector<HTMLTextAreaElement>(
                        'textarea[aria-label^="Message "]',
                      );
                      if (el) {
                        const setter = Object.getOwnPropertyDescriptor(
                          HTMLTextAreaElement.prototype,
                          'value',
                        )?.set;
                        setter?.call(el, ex);
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.focus();
                      }
                    }}
                  >
                    <span className="icon-tile size-8 shrink-0">
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[0.72em] font-semibold uppercase tracking-wider text-faint">
                        {tag}
                      </span>
                      <span className="mt-0.5 block text-[0.88em] leading-snug text-muted group-hover:text-fg">
                        {ex}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {list.map((m) => (
            <MessageView
              key={m.id}
              message={m}
              isLast={m.id === lastAssistant?.id}
              onRetry={
                canRetry
                  ? () => void retry(conversation.id).catch((e) => toast(errorInfo(e).message, 'error'))
                  : undefined
              }
            />
          ))}

          {run && (
            <div className="space-y-3" data-testid="live-run">
              <div className="mb-1.5 flex items-center gap-2.5 text-[0.78em]">
                <Orb state={orb} size={26} />
                <span className="font-semibold tracking-widest text-accent">{assistantName()}</span>
              </div>
              {run.task && <TaskProgress task={run.task} />}
              <ToolActivityList tools={run.tools} live />
              {run.text && (
                <div className={run.phase === 'streaming' ? 'stream-caret' : undefined}>
                  <Markdown text={run.text} />
                </div>
              )}
              {myApprovals.map((a) => (
                <ApprovalCard
                  key={a.id}
                  approval={a}
                  onResolve={(ok, always) =>
                    resolveApproval(a.id, ok, always).catch((e) => toast(errorInfo(e).message, 'error'))
                  }
                />
              ))}
              <PhaseIndicator phase={run.phase} detail={run.detail} startedAt={run.startedAt} />
            </div>
          )}

          {runError && !run && !list.some((m) => m.error) && (
            <ErrorBanner error={runError} onRetry={() => void retry(conversation.id)} />
          )}
          {!run && lastAssistant?.taskId && (
            <button
              type="button"
              className="text-[0.82em] text-faint hover:text-accent"
              onClick={() => navigate({ name: 'tasks', taskId: lastAssistant.taskId! })}
            >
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
        <p className="text-muted">
          “{conversation.title}” and its messages will be permanently deleted. Tasks and memories created from
          it are kept.
        </p>
      </Modal>
    </div>
  );
}
