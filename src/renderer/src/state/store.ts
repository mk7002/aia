import { create } from 'zustand';
import type {
  AgentEvent,
  AgentPhase,
  AppInfo,
  Approval,
  Conversation,
  DeepPartial,
  FridayErrorInfo,
  MemoryRef,
  Message,
  ProviderStatus,
  Settings,
  Task,
  ToolActivity,
  SyncRun,
  ClaudeJob,
  ClaudeLimits,
  ClaudeSession,
} from '@shared/types';
import type { ShortcutRun } from '@shared/shortcuts';
import { call } from '../lib/api';

export type Route =
  | { name: 'chat'; conversationId: string | null }
  | { name: 'dashboard' }
  | { name: 'chips' }
  | { name: 'usage' }
  | { name: 'routines' }
  | { name: 'shortcuts'; shortcutId?: string; run?: boolean }
  | { name: 'challenges'; challengeId?: string }
  | { name: 'daily'; reportId?: string }
  | { name: 'engineering'; sessionId?: string }
  | { name: 'knowledge'; entityId?: string }
  | { name: 'workday'; tab?: string }
  | { name: 'projects'; projectId?: string }
  | { name: 'tasks'; taskId?: string }
  | { name: 'memory' }
  | { name: 'skills' }
  | { name: 'activity' }
  | { name: 'settings'; section?: string };

export interface LiveRun {
  runId: string;
  phase: AgentPhase;
  detail?: string;
  text: string;
  tools: ToolActivity[];
  refs: MemoryRef[];
  task: Task | null;
  startedAt: number;
}

export interface Toast {
  id: number;
  tone: 'info' | 'success' | 'error';
  message: string;
}

interface State {
  route: Route;
  info: AppInfo | null;
  settings: Settings | null;
  provider: ProviderStatus | null;
  conversations: Conversation[];
  messages: Record<string, Message[]>;
  live: Record<string, LiveRun>;
  runErrors: Record<string, FridayErrorInfo | undefined>;
  approvals: Approval[];
  toasts: Toast[];
  activeProjectId: string | null;
  /** FRIDAY is speaking a reply aloud. */
  speaking: boolean;
  importProgress: Extract<AgentEvent, { type: 'import_progress' }> | null;
  /** Last live-sync run (Claude Code / claude.ai), for refreshing the Sync tab. */
  lastSync: SyncRun | null;
  /** Latest run per shortcut (live while running). */
  shortcutRuns: Record<string, ShortcutRun>;
  /** Bumped whenever a challenge changes (screens reload on it). */
  challengeTick: number;
  /** Bumped when a standup / wrap-up is written. */
  dailyTick: number;
  /** Bumped when Workday data changes (sync finished). */
  workdayTick: number;
  /** Latest state of each Engineering Mode session seen in this window (live updates). */
  engineering: Record<string, import('@shared/engineering').EngineeringSession>;
  /** What Claude is doing: FRIDAY's own requests, other Claude Code sessions on this Mac, plan limits. */
  claude: { jobs: ClaudeJob[]; sessions: ClaudeSession[]; limits: ClaudeLimits | null; sessionsAt: number };
  refreshClaude(): Promise<void>;
  paletteOpen: boolean;
  setPaletteOpen(open: boolean): void;

  navigate(route: Route): void;
  bootstrap(): Promise<void>;
  refreshConversations(search?: string): Promise<void>;
  loadMessages(conversationId: string): Promise<void>;
  newConversation(projectId?: string | null): Promise<Conversation>;
  sendMessage(
    conversationId: string,
    text: string,
    attachments?: string[],
    skills?: Array<{ id: string; name: string }>,
  ): Promise<void>;
  retry(conversationId: string): Promise<void>;
  stop(runId?: string): Promise<void>;
  resolveApproval(id: string, approved: boolean, always?: boolean): Promise<void>;
  updateSettings(patch: DeepPartial<Settings>): Promise<void>;
  setProvider(p: ProviderStatus): void;
  setActiveProject(id: string | null): void;
  toast(message: string, tone?: Toast['tone']): void;
  dismissToast(id: number): void;
  handleEvent(e: AgentEvent): void;
}

let toastSeq = 0;

// Plays audio from the custom voice service (sent by the main process). One clip at a time.
let currentAudio: HTMLAudioElement | null = null;
function playCustomAudio(base64: string, mime: string, onEnded: () => void): void {
  stopCustomAudio();
  try {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const audio = new Audio(url);
    currentAudio = audio;
    const done = () => {
      URL.revokeObjectURL(url);
      if (currentAudio === audio) currentAudio = null;
      onEnded();
    };
    audio.onended = done;
    audio.onerror = done;
    void audio.play().catch(done);
  } catch {
    onEnded();
  }
}
export function stopCustomAudio(): void {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
}

export const useApp = create<State>((set, get) => ({
  route: { name: 'chat', conversationId: null },
  info: null,
  settings: null,
  provider: null,
  conversations: [],
  messages: {},
  live: {},
  runErrors: {},
  approvals: [],
  toasts: [],
  activeProjectId: null,
  speaking: false,
  importProgress: null,
  lastSync: null,
  shortcutRuns: {},
  challengeTick: 0,
  dailyTick: 0,
  workdayTick: 0,
  engineering: {},
  claude: { jobs: [], sessions: [], limits: null, sessionsAt: 0 },
  async refreshClaude() {
    try {
      const a = await call('claude:activity');
      set({ claude: { jobs: a.jobs, sessions: a.sessions, limits: a.limits, sessionsAt: Date.now() } });
    } catch {
      /* keep the last snapshot */
    }
  },
  paletteOpen: false,
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),

  navigate: (route) => set({ route }),

  async bootstrap() {
    const [info, settings, provider, conversations, approvals] = await Promise.all([
      call('app:info'),
      call('settings:get'),
      call('provider:status'),
      call('chat:listConversations', { limit: 100 }),
      call('approval:list', { status: 'pending' }),
    ]);
    set({ info, settings, provider, conversations, approvals });
    if (!provider.configured) set({ route: { name: 'dashboard' } });
    else if (conversations[0]) {
      set({ route: { name: 'chat', conversationId: conversations[0].id } });
      await get().loadMessages(conversations[0].id);
    }
  },

  async refreshConversations(search) {
    set({ conversations: await call('chat:listConversations', { limit: 200, search: search || undefined }) });
  },

  async loadMessages(conversationId) {
    const msgs = await call('chat:getMessages', { conversationId });
    set((s) => ({ messages: { ...s.messages, [conversationId]: msgs } }));
  },

  async newConversation(projectId) {
    const c = await call('chat:createConversation', {
      projectId: projectId ?? get().activeProjectId ?? null,
    });
    set((s) => ({
      conversations: [c, ...s.conversations],
      messages: { ...s.messages, [c.id]: [] },
      route: { name: 'chat', conversationId: c.id },
    }));
    return c;
  },

  async sendMessage(conversationId, text, attachments, skills) {
    set((s) => ({ runErrors: { ...s.runErrors, [conversationId]: undefined } }));
    const optimistic: Message = {
      id: `pending-${Date.now()}`,
      conversationId,
      role: 'user',
      text,
      createdAt: new Date().toISOString(),
      taskId: null,
      status: 'complete',
      skills,
    };
    set((s) => ({
      messages: { ...s.messages, [conversationId]: [...(s.messages[conversationId] ?? []), optimistic] },
    }));
    try {
      const conv = get().conversations.find((c) => c.id === conversationId);
      const { runId } = await call('chat:send', {
        conversationId,
        text,
        attachments,
        projectId: conv?.projectId ?? undefined,
        skillIds: skills?.map((s) => s.id),
      });
      set((s) => ({
        live: {
          ...s.live,
          [conversationId]: s.live[conversationId] ?? {
            runId,
            phase: 'searching_memory',
            text: '',
            tools: [],
            refs: [],
            task: null,
            startedAt: Date.now(),
          },
        },
      }));
      await get().loadMessages(conversationId);
    } catch (err) {
      // The composer reports the failure (toast) and keeps the draft; nothing was sent.
      set((s) => ({
        messages: {
          ...s.messages,
          [conversationId]: (s.messages[conversationId] ?? []).filter((m) => m.id !== optimistic.id),
        },
      }));
      throw err;
    }
  },

  async retry(conversationId) {
    set((s) => ({ runErrors: { ...s.runErrors, [conversationId]: undefined } }));
    const { runId } = await call('chat:retry', { conversationId });
    set((s) => ({
      live: {
        ...s.live,
        [conversationId]: {
          runId,
          phase: 'searching_memory',
          text: '',
          tools: [],
          refs: [],
          task: null,
          startedAt: Date.now(),
        },
      },
    }));
    await get().loadMessages(conversationId);
  },

  async stop(runId) {
    await call('chat:stop', { runId });
  },

  async resolveApproval(id, approved, always) {
    await call('approval:resolve', { id, approved, ...(always ? { always } : {}) });
    set((s) => ({ approvals: s.approvals.filter((a) => a.id !== id) }));
  },

  async updateSettings(patch) {
    const settings = await call('settings:update', patch);
    set({ settings });
  },

  setProvider: (provider) => set({ provider }),
  setActiveProject: (activeProjectId) => set({ activeProjectId }),

  toast(message, tone = 'info') {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts, { id, tone, message }] }));
    setTimeout(() => get().dismissToast(id), tone === 'error' ? 8000 : 4000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  handleEvent(e) {
    if (e.type === 'voice') {
      if (!e.speaking) stopCustomAudio();
      set({ speaking: e.speaking });
      return;
    }
    if (e.type === 'speak_audio') {
      playCustomAudio(e.audio, e.mime, () => set({ speaking: false }));
      return;
    }
    if (e.type === 'workday_updated') {
      set((s) => ({ workdayTick: s.workdayTick + 1 }));
      return;
    }
    if (e.type === 'engineering_updated') {
      set((s) => ({ engineering: { ...s.engineering, [e.session.id]: e.session } }));
      return;
    }
    if (e.type === 'daily_report') {
      set((s) => ({ dailyTick: s.dailyTick + 1 }));
      return;
    }
    if (e.type === 'challenge_updated' || e.type === 'challenge_deleted') {
      set((s) => ({ challengeTick: s.challengeTick + 1 }));
      return;
    }
    if (e.type === 'challenge_celebrate') {
      get().toast(`🏆 Perfect day! All ${e.count} challenges done.`, 'success');
      return;
    }
    if (e.type === 'shortcut_run') {
      const prev = get().shortcutRuns[e.run.shortcutId];
      set((s) => ({ shortcutRuns: { ...s.shortcutRuns, [e.run.shortcutId]: e.run } }));
      if (prev?.status === 'running' && e.run.status !== 'running') {
        if (e.run.status === 'completed')
          get().toast(
            `⚡ ${e.run.shortcutName} finished${e.run.output ? `: ${e.run.output.slice(0, 120)}` : ''}`,
            'success',
          );
        else if (e.run.status === 'failed')
          get().toast(
            `⚡ ${e.run.shortcutName} failed: ${e.run.steps.find((x) => x.status === 'failed')?.error ?? 'a step failed'}`,
            'error',
          );
      }
      return;
    }
    if (e.type === 'claude_jobs') {
      set((s) => ({ claude: { ...s.claude, jobs: e.jobs } }));
      return;
    }
    if (e.type === 'claude_limits') {
      set((s) => ({ claude: { ...s.claude, limits: e.limits } }));
      return;
    }
    if (e.type === 'sync_completed') {
      const r = e.run;
      set({ lastSync: r });
      const label = r.source === 'claude-code' ? 'Claude Code' : 'Claude export';
      if (r.error) get().toast(`${label} sync failed: ${r.error}`, 'error');
      else if (r.imported || r.updated || r.docs)
        get().toast(
          `${label} synced: ${r.imported} new, ${r.updated} updated conversations${r.docs ? `, ${r.docs} notes` : ''}.`,
          'success',
        );
      return;
    }
    if (e.type === 'import_progress') {
      set({ importProgress: e });
      if (e.finished && e.done > 0)
        get().toast(
          `Distilled ${e.done} conversation${e.done === 1 ? '' : 's'}: ${e.proposed} memories proposed for your review.`,
          'success',
        );
      return;
    }
    if (e.type === 'reminder') {
      get().toast(`${e.missed ? 'Missed reminder' : 'Reminder'}: ${e.schedule.title}`, 'info');
      return;
    }
    if (e.type === 'ui_command') {
      if (e.command === 'open_conversation' && e.conversationId) {
        set({ route: { name: 'chat', conversationId: e.conversationId } });
        void get().refreshConversations();
        void get().loadMessages(e.conversationId);
      } else if (e.command === 'open_palette') set({ paletteOpen: true });
      else if (e.command === 'navigate' && e.link) {
        const l = e.link;
        if (l.route === 'chat' && l.id) {
          set({ route: { name: 'chat', conversationId: l.id } });
          void get().loadMessages(l.id);
        } else if (l.route === 'shortcuts') set({ route: { name: 'shortcuts', shortcutId: l.id } });
        else if (l.route === 'challenges') set({ route: { name: 'challenges', challengeId: l.id } });
        else if (l.route === 'daily') set({ route: { name: 'daily', reportId: l.id } });
        else if (l.route === 'workday') set({ route: { name: 'workday' } });
        else set({ route: { name: l.route } as Route });
      }
      return;
    }
    if (e.type === 'conversation_updated') {
      set((s) => {
        const exists = s.conversations.some((c) => c.id === e.conversation.id);
        const list = exists
          ? s.conversations.map((c) => (c.id === e.conversation.id ? e.conversation : c))
          : [e.conversation, ...s.conversations];
        return { conversations: [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
      });
      return;
    }
    const cid = e.conversationId;
    const ensure = (s: State): LiveRun =>
      s.live[cid] ?? {
        runId: e.runId,
        phase: 'calling_model',
        text: '',
        tools: [],
        refs: [],
        task: null,
        startedAt: Date.now(),
      };
    const patch = (fn: (r: LiveRun) => LiveRun) =>
      set((s) => ({ live: { ...s.live, [cid]: fn(ensure(s)) } }));
    switch (e.type) {
      case 'phase':
        patch((r) => ({ ...r, runId: e.runId, phase: e.phase, detail: e.detail }));
        break;
      case 'text_delta':
        patch((r) => ({ ...r, text: r.text + e.text }));
        break;
      case 'tool_started':
      case 'tool_finished':
        patch((r) => {
          const idx = r.tools.findIndex((t) => t.id === e.activity.id && e.activity.id);
          const tools =
            idx >= 0 ? r.tools.map((t, i) => (i === idx ? e.activity : t)) : [...r.tools, e.activity];
          // Separate streamed text segments so text before and after tool calls reads naturally.
          return {
            ...r,
            tools,
            text:
              e.type === 'tool_started' && idx < 0 && r.text && !r.text.endsWith('\n\n')
                ? r.text + '\n\n'
                : r.text,
          };
        });
        break;
      case 'memory_used':
        patch((r) => ({ ...r, refs: e.refs }));
        break;
      case 'task_updated':
        patch((r) => ({ ...r, task: e.task }));
        break;
      case 'approval_requested':
        set((s) => ({ approvals: [e.approval, ...s.approvals.filter((a) => a.id !== e.approval.id)] }));
        break;
      case 'approval_resolved':
        set((s) => ({ approvals: s.approvals.filter((a) => a.id !== e.approval.id) }));
        break;
      case 'message_saved':
        set((s) => {
          const existing = (s.messages[cid] ?? []).filter((m) => !m.id.startsWith('pending-'));
          return {
            messages: { ...s.messages, [cid]: [...existing.filter((m) => m.id !== e.message.id), e.message] },
          };
        });
        break;
      case 'run_finished':
        set((s) => {
          const live = { ...s.live };
          delete live[cid];
          return { live, runErrors: { ...s.runErrors, [cid]: e.status === 'error' ? e.error : undefined } };
        });
        void get().loadMessages(cid);
        break;
    }
  },
}));

/** The orb's state, derived from live runs, voice and the provider connection. */
export function useOrbState(): import('../components/hud/Orb').OrbState {
  return useApp((s) => {
    const runs = Object.values(s.live);
    if (s.approvals.length || runs.some((r) => r.phase === 'waiting_approval')) return 'waiting';
    if (runs.some((r) => r.phase === 'running_tool')) return 'working';
    if (runs.length) return 'thinking';
    if (s.speaking) return 'speaking';
    if (Object.values(s.runErrors).some(Boolean)) return 'error';
    if (s.provider && !s.provider.configured) return 'offline';
    return 'idle';
  });
}
