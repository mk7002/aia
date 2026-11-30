import type { AgentEvent, AppInfo, Conversation, DashboardData, ProviderStatus, Settings, Task } from '../../src/shared/types';
import { DEFAULT_SETTINGS, deepMerge } from '../../src/main/core/settings';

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
  const routines: unknown[] = [];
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
      'app:copy': () => undefined,
      'engineering:list': () => [],
      'workday:status': () => ({ slack: { connected: false, team: null, user: null, lastSyncAt: null, error: null, scopes: [] }, google: { connected: false, email: null, clientConfigured: false, lastSyncAt: null, error: null, scopes: [] }, syncing: false, pendingExtraction: 0 }),
      'settings:get': () => settings,
      'settings:update': (patch) => {
        settings = deepMerge(settings, patch);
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
      'permissions:rules': () => [],
      'approval:resolve': (req) => ({ id: (req as { id: string }).id, status: (req as { approved: boolean }).approved ? 'approved' : 'denied' }),
      'projects:list': () => [],
      'app:dashboard': () => dashboard,
      'tasks:list': () => [task(), task({ id: 't2', title: 'Old task', status: 'completed', progress: 1 })],
      'tasks:get': (req) => ({ task: task({ id: (req as { id: string }).id }), tools: [], fileChanges: [], approvals: [] }),
      'tasks:cancel': () => undefined,
      'chips:list': () => [
        { id: 'chip1', name: 'FRIDAY', description: '', createdAt: now(), path: '/c/friday', active: true, available: true, lastLoadedAt: now(), accent: 'cyan' },
        { id: 'chip2', name: 'JARVIS', description: 'Research', createdAt: now(), path: '/c/jarvis', active: false, available: true, lastLoadedAt: null, accent: 'blue' },
      ],
      'chips:load': () => ({}),
      'memory:list': () => [],
      'skills:list': () => [],
      'briefing:get': () => ({ greeting: 'Good evening, boss.', summary: 'All systems nominal.', items: [{ id: 'backup', tone: 'info', title: 'Automatic backups are off' }], generatedAt: now() }),
      'system:vitals': () => ({ cpuPercent: 37, memory: { usedBytes: 8e9, totalBytes: 16e9 }, disk: { freeBytes: 2e11, totalBytes: 5e11 }, battery: { percent: 81, charging: false }, loadAverage: 2.1, uptimeSeconds: 90000, host: 'mac', sampledAt: now() }),
      'routines:list': () => routines,
      'routines:create': (req) => {
        const r = { id: `r${routines.length + 1}`, enabled: true, lastRunAt: null, lastStatus: null, createdAt: now(), prompt: '', ...(req as object), nextRunAt: (req as { at: string }).at };
        routines.push(r);
        return r;
      },
      'voice:voices': () => [{ name: 'Samantha', locale: 'en_US' }],
      'voice:speak': () => ({ spoken: true }),
      'voice:status': () => ({ hasKey: false, systemAvailable: true }),
      'voice:setKey': () => undefined,
      'voice:stop': () => undefined,
      'window:quickAsk': () => undefined,
      'shortcuts:list': () => [],
      'challenges:list': () => [],
      'daily:get': () => ({ settings: { standup: { enabled: true, time: '09:00', days: [1, 2, 3, 4, 5] }, wrapup: { enabled: true, time: '18:00', days: [1, 2, 3, 4, 5] } }, reports: [] }),
      'shortcuts:automations': () => ({ paused: false }),
      'chat:models': () => (settings.ai.provider === 'claude-code'
        ? { provider: 'claude-code', defaultId: '', defaultLabel: 'Account default', source: 'builtin', options: [{ id: 'opus', label: 'Opus', description: 'Most capable' }, { id: 'sonnet', label: 'Sonnet', description: 'Fast and smart' }, { id: 'haiku', label: 'Haiku', description: 'Fastest' }] }
        : { provider: 'anthropic', defaultId: 'claude-opus-5-5', defaultLabel: 'Claude Opus 5.5', source: 'account', options: [{ id: 'claude-opus-5-5', label: 'Claude Opus 5.5', description: 'Most capable' }, { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', description: 'Fast and smart' }] }),
      'claude:activity': () => ({
        jobs: [],
        sessions: [
          {
            pid: 4242, sessionId: 's1', name: 'friday-dev', host: 'VS Code', project: 'friday', cwd: '/Users/me/friday', state: 'working', stateSource: 'claude', cpuPercent: 23, runningSeconds: 4000, childProcesses: 5,
            tasks: [
              { id: 't1', taskId: 'b1', kind: 'shell', title: 'Run the test suite in the background', detail: null, status: 'running', startedAt: new Date(Date.now() - 120000).toISOString(), endedAt: null, summary: null, lastOutputAt: new Date(Date.now() - 3000).toISOString(), outputBytes: 20480 },
              { id: 't2', taskId: 'a1', kind: 'agent', title: 'Research Compose APIs', detail: 'web-fetch', status: 'running', startedAt: new Date(Date.now() - 60000).toISOString(), endedAt: null, summary: null, lastOutputAt: null, outputBytes: null },
              { id: 't3', taskId: 'b0', kind: 'shell', title: 'Build release APK', detail: null, status: 'completed', startedAt: new Date(Date.now() - 600000).toISOString(), endedAt: new Date(Date.now() - 300000).toISOString(), summary: 'Background command "Build release APK" completed (exit code 0)', lastOutputAt: null, outputBytes: null },
            ],
          },
        ],
        limits: { observedAt: now(), status: 'allowed_warning', limitingWindow: 'five_hour', session: { usedPercent: 92, resetsAt: new Date(Date.now() + 90 * 60000).toISOString(), status: 'allowed_warning' }, weekly: { usedPercent: 31, resetsAt: new Date(Date.now() + 3 * 86400000).toISOString(), status: 'allowed' }, other: [], extraUsage: 'disabled' },
      }),
      'claude:checkLimits': () => ({ observedAt: now(), status: 'allowed', limitingWindow: 'five_hour', session: { usedPercent: 10, resetsAt: null, status: 'allowed' }, weekly: null, other: [], extraUsage: 'unknown' }),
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
