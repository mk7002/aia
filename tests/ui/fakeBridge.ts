import type { AgentEvent, AppInfo, Conversation, DashboardData, ProviderStatus, Settings, Task } from '../../src/shared/types';
import { DEFAULT_SETTINGS } from '../../src/main/core/settings';

type Handler = (req: unknown) => unknown;

export interface FakeBridge {
  calls: Array<{ channel: string; req: unknown }>;
  handlers: Record<string, Handler>;
  emit(e: AgentEvent): void;
  install(): void;
}

export const now = () => new Date().toISOString();

export function conversation(id = 'c1', title = 'Gradle issue'): Conversation {
  return { id, title, projectId: null, createdAt: now(), updatedAt: now(), messageCount: 0 };
}

export function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'Fix the build',
    description: '',
    status: 'running',
    conversationId: 'c1',
    projectId: null,
    plan: [
      { id: 's1', title: 'Reproduce', status: 'done' },
      { id: 's2', title: 'Fix', status: 'in_progress' },
    ],
    progress: 0.5,
    iterations: 2,
    retryCount: 0,
    error: null,
    finalReport: null,
    createdAt: now(),
    startedAt: now(),
    finishedAt: null,
    updatedAt: now(),
    ...overrides,
  };
}

export function createBridge(opts: { configured?: boolean; conversations?: Conversation[] } = {}): FakeBridge {
  let listener: ((e: AgentEvent) => void) | null = null;
  let settings: Settings = structuredClone(DEFAULT_SETTINGS);
  let provider: ProviderStatus = { provider: 'anthropic', configured: opts.configured ?? true, credentialSource: opts.configured === false ? 'none' : 'keychain', secureStorageAvailable: true };
  const claudeCodeStatus: ProviderStatus = {
    provider: 'claude-code',
    configured: true,
    credentialSource: 'claude-code',
    secureStorageAvailable: true,
    claudeCode: { found: true, path: '/opt/homebrew/bin/claude', version: '2.1.300', loggedIn: true, authMethod: 'claude.ai', email: 'me@example.com', message: 'Signed in as me@example.com (claude.ai).' },
  };
  const info: AppInfo = { chip: { id: 'chip1', name: 'FRIDAY', description: '', createdAt: now() }, version: '0.1.0', dataDir: '/Users/test/FRIDAY', electron: '45', node: '24', platform: 'darwin arm64', startupWarnings: [] };
  const dashboard: DashboardData = {
    recentConversations: [],
    activeTasks: [],
    recentCompletedTasks: [],
    recentProjects: [],
    recentActivity: [],
    pendingApprovals: [],
    counts: { conversations: 3, memories: 7, projects: 1, tasksCompleted: 4, tasksFailed: 1 },
    provider,
    storage: { dataDirBytes: 1024, databaseBytes: 512, workspaceBytes: 0 },
  };
  const bridge: FakeBridge = {
    calls: [],
    handlers: {
      'app:info': () => info,
      'settings:get': () => settings,
      'settings:update': (patch) => {
        const p = patch as Partial<Record<keyof Settings, object>>;
        settings = { ...settings, ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, { ...(settings as unknown as Record<string, object>)[k], ...v }])) } as Settings;
        return settings;
      },
      'provider:status': () => provider,
      'provider:refreshStatus': () => (provider = settings.ai.provider === 'claude-code' ? claudeCodeStatus : provider),
      'chat:listConversations': () => opts.conversations ?? [conversation()],
      'chat:getMessages': () => [],
      'chat:createConversation': () => conversation('c-new', 'New conversation'),
      'chat:send': () => ({ runId: 'run1' }),
      'chat:retry': () => ({ runId: 'run2' }),
      'chat:stop': () => undefined,
      'approval:list': () => [],
      'approval:resolve': (req) => ({ id: (req as { id: string }).id, status: (req as { approved: boolean }).approved ? 'approved' : 'denied' }),
      'projects:list': () => [],
      'app:dashboard': () => dashboard,
      'tasks:list': () => [task(), task({ id: 't2', title: 'Old task', status: 'completed', progress: 1 })],
      'tasks:get': (req) => ({ task: task({ id: (req as { id: string }).id }), tools: [], fileChanges: [], approvals: [] }),
      'tasks:cancel': () => undefined,
    },
    emit(e) {
      listener?.(e);
    },
    install() {
      (window as unknown as { friday: unknown }).friday = {
        invoke: async (channel: string, req: unknown) => {
          bridge.calls.push({ channel, req });
          const h = bridge.handlers[channel];
          if (!h) return { ok: false, error: { category: 'internal', message: `no fake for ${channel}`, retryable: false } };
          try {
            return { ok: true, data: await h(req) };
          } catch (err) {
            return { ok: false, error: { category: 'internal', message: (err as Error).message, retryable: false } };
          }
        },
        onEvent: (l: (e: AgentEvent) => void) => {
          listener = l;
          return () => {
            listener = null;
          };
        },
      };
    },
  };
  return bridge;
}
