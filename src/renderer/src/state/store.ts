import { create } from 'zustand';
import type { AgentEvent, AgentPhase, AppInfo, Approval, Conversation, DeepPartial, FridayErrorInfo, MemoryRef, Message, ProviderStatus, Settings, Task, ToolActivity } from '@shared/types';
import { call } from '../lib/api';

export type Route =
  | { name: 'chat'; conversationId: string | null }
  | { name: 'dashboard' }
  | { name: 'chips' }
  | { name: 'usage' }
  | { name: 'projects'; projectId?: string }
  | { name: 'tasks'; taskId?: string }
  | { name: 'memory' }
  | { name: 'skills' }
  | { name: 'activity' }
  | { name: 'parity' }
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

  navigate(route: Route): void;
  bootstrap(): Promise<void>;
  refreshConversations(search?: string): Promise<void>;
  loadMessages(conversationId: string): Promise<void>;
  newConversation(projectId?: string | null): Promise<Conversation>;
  sendMessage(conversationId: string, text: string, attachments?: string[]): Promise<void>;
  retry(conversationId: string): Promise<void>;
  stop(runId?: string): Promise<void>;
  resolveApproval(id: string, approved: boolean): Promise<void>;
  updateSettings(patch: DeepPartial<Settings>): Promise<void>;
  setProvider(p: ProviderStatus): void;
  setActiveProject(id: string | null): void;
  toast(message: string, tone?: Toast['tone']): void;
  dismissToast(id: number): void;
  handleEvent(e: AgentEvent): void;
}

let toastSeq = 0;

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
    const c = await call('chat:createConversation', { projectId: projectId ?? get().activeProjectId ?? null });
    set((s) => ({ conversations: [c, ...s.conversations], messages: { ...s.messages, [c.id]: [] }, route: { name: 'chat', conversationId: c.id } }));
    return c;
  },

  async sendMessage(conversationId, text, attachments) {
    set((s) => ({ runErrors: { ...s.runErrors, [conversationId]: undefined } }));
    const optimistic: Message = { id: `pending-${Date.now()}`, conversationId, role: 'user', text, createdAt: new Date().toISOString(), taskId: null, status: 'complete' };
    set((s) => ({ messages: { ...s.messages, [conversationId]: [...(s.messages[conversationId] ?? []), optimistic] } }));
    try {
      const conv = get().conversations.find((c) => c.id === conversationId);
      const { runId } = await call('chat:send', { conversationId, text, attachments, projectId: conv?.projectId ?? undefined });
      set((s) => ({ live: { ...s.live, [conversationId]: s.live[conversationId] ?? { runId, phase: 'searching_memory', text: '', tools: [], refs: [], task: null, startedAt: Date.now() } } }));
      await get().loadMessages(conversationId);
    } catch (err) {
      // The composer reports the failure (toast) and keeps the draft; nothing was sent.
      set((s) => ({ messages: { ...s.messages, [conversationId]: (s.messages[conversationId] ?? []).filter((m) => m.id !== optimistic.id) } }));
      throw err;
    }
  },

  async retry(conversationId) {
    set((s) => ({ runErrors: { ...s.runErrors, [conversationId]: undefined } }));
    const { runId } = await call('chat:retry', { conversationId });
    set((s) => ({ live: { ...s.live, [conversationId]: { runId, phase: 'searching_memory', text: '', tools: [], refs: [], task: null, startedAt: Date.now() } } }));
    await get().loadMessages(conversationId);
  },

  async stop(runId) {
    await call('chat:stop', { runId });
  },

  async resolveApproval(id, approved) {
    await call('approval:resolve', { id, approved });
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
    if (e.type === 'conversation_updated') {
      set((s) => {
        const exists = s.conversations.some((c) => c.id === e.conversation.id);
        const list = exists ? s.conversations.map((c) => (c.id === e.conversation.id ? e.conversation : c)) : [e.conversation, ...s.conversations];
        return { conversations: [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) };
      });
      return;
    }
    const cid = e.conversationId;
    const ensure = (s: State): LiveRun => s.live[cid] ?? { runId: e.runId, phase: 'calling_model', text: '', tools: [], refs: [], task: null, startedAt: Date.now() };
    const patch = (fn: (r: LiveRun) => LiveRun) => set((s) => ({ live: { ...s.live, [cid]: fn(ensure(s)) } }));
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
          const tools = idx >= 0 ? r.tools.map((t, i) => (i === idx ? e.activity : t)) : [...r.tools, e.activity];
          // Separate streamed text segments so text before and after tool calls reads naturally.
          return { ...r, tools, text: e.type === 'tool_started' && idx < 0 && r.text && !r.text.endsWith('\n\n') ? r.text + '\n\n' : r.text };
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
          return { messages: { ...s.messages, [cid]: [...existing.filter((m) => m.id !== e.message.id), e.message] } };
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
