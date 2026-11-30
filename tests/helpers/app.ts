import path from 'node:path';
import type { AgentEvent } from '../../src/shared/types';
import { MemoryCredentialStore } from '../../src/main/credentials/credentialStore';
import { FridayApp } from '../../src/main/services/app';
import type { ToolContext } from '../../src/main/tools/types';
import type { DesktopHooks } from '../../src/main/shortcuts/shortcutService';
import { tempDir } from './env';

export interface TestApp {
  app: FridayApp;
  dir: string;
  events: AgentEvent[];
  creds: MemoryCredentialStore;
  cleanup: () => Promise<void>;
}

export async function createTestApp(
  opts: {
    fetch?: typeof fetch;
    apiKey?: string | null;
    dataDir?: string;
    notify?: (t: string, b: string) => void;
    desktop?: DesktopHooks;
    chipName?: string;
    scheduler?: boolean;
    connectors?: import('../../src/main/connectors/connectorService').ConnectorDeps;
    workday?: import('../../src/main/workday/workdayService').WorkdayDeps;
  } = {},
): Promise<TestApp> {
  const t = tempDir('friday-app-');
  const events: AgentEvent[] = [];
  const creds = new MemoryCredentialStore();
  if (opts.apiKey !== null)
    await creds.set('anthropic_api_key', opts.apiKey ?? 'sk-ant-test-0123456789abcdefghij');
  const app = await FridayApp.create({
    dataDir: opts.dataDir ?? path.join(t.dir, 'FRIDAY'),
    ...(opts.chipName ? { chipName: opts.chipName } : {}),
    appVersion: '0.0.0-test',
    credentials: creds,
    emit: (e) => events.push(e),
    providerFetch: opts.fetch,
    providerBaseURL: 'https://api.test.local',
    fileLogging: false,
    voiceBinary: path.join(__dirname, 'fake-say.cjs'),
    notify: opts.notify,
    desktop: opts.desktop,
    scheduler: opts.scheduler ?? false,
    // Never read the developer's real ~/.claude.json or run `claude mcp list` in tests.
    connectors: opts.connectors ?? { claudeJson: path.join(t.dir, 'no-claude.json'), listClaudeAi: async () => [] },
    // Never call real Slack/Google in tests.
    workday: opts.workday ?? { fetch: (async () => new Response('{}', { status: 500 })) as typeof fetch },
  });
  return {
    app,
    dir: t.dir,
    events,
    creds,
    cleanup: async () => {
      await app.close();
      t.cleanup();
    },
  };
}

/** Tool context for direct registry calls in tests. */
export function toolContext(app: FridayApp, overrides: Partial<ToolContext> = {}): ToolContext {
  let taskId: string | null = null;
  const ctx: ToolContext = {
    taskId: null,
    conversationId: null,
    projectId: null,
    cwd: app.workspaceDir(),
    signal: new AbortController().signal,
    services: app.toolServices(),
    ensureTask: () => {
      if (!taskId)
        taskId = app.tasks.create({
          title: 'test task',
          description: '',
          conversationId: null,
          projectId: null,
        }).id;
      ctx.taskId = taskId;
      return taskId;
    },
    ...overrides,
  };
  return ctx;
}

export const approveAll = async () => true;
export const denyAll = async () => false;

export async function waitFor<T>(fn: () => T | undefined | null | false, timeoutMs = 10_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}
