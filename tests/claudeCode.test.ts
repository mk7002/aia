import { chmodSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEvent } from '../src/shared/types';
import { FridayApp } from '../src/main/services/app';
import { MemoryCredentialStore } from '../src/main/credentials/credentialStore';
import { startToolBridge } from '../src/main/providers/claudeCode/toolBridge';
import { claudeCodeArgs, mapClaudeCodeError } from '../src/main/providers/claudeCode/runner';
import { claudeCodePrompt } from '../src/main/agent/engine';
import { tempDir } from './helpers/env';
import { waitFor } from './helpers/app';

const FAKE = path.join(__dirname, 'helpers', 'fake-claude.cjs');
beforeAll(() => chmodSync(FAKE, 0o755));

interface CcApp {
  app: FridayApp;
  events: AgentEvent[];
  cleanup: () => Promise<void>;
}
let t: CcApp | null = null;
afterEach(async () => {
  await t?.cleanup();
  t = null;
  delete process.env.CLAUDE_CONFIG_DIR;
});

async function ccApp(): Promise<CcApp> {
  const d = tempDir('friday-cc-');
  const events: AgentEvent[] = [];
  // An API key is present on purpose: it must NOT be passed to Claude Code.
  process.env.ANTHROPIC_API_KEY = 'sk-ant-should-not-reach-claude-code-0000';
  const app = await FridayApp.create({
    dataDir: path.join(d.dir, 'FRIDAY'),
    appVersion: 'test',
    credentials: new MemoryCredentialStore(),
    emit: (e) => events.push(e),
    claudeCodeBinary: FAKE,
    fileLogging: false,
    connectors: { claudeJson: path.join(d.dir, 'no-claude.json'), listClaudeAi: async () => [] },
  });
  await app.settings.update({ ai: { provider: 'claude-code' } });
  return {
    app,
    events,
    cleanup: async () => {
      delete process.env.ANTHROPIC_API_KEY;
      await app.close();
      d.cleanup();
    },
  };
}

async function run(app: FridayApp, text: string) {
  const c = app.conversations.create('New conversation');
  const r = app.engine.send({ conversationId: c.id, text });
  return { conversationId: c.id, ...r };
}
const lastInvocation = (app: FridayApp) => JSON.parse(readFileSync(path.join(app.paths.root, 'runtime', 'claude-code', 'last-invocation.json'), 'utf8'));
const finished = (events: AgentEvent[], runId: string) => events.find((e): e is Extract<AgentEvent, { type: 'run_finished' }> => e.type === 'run_finished' && e.runId === runId);

describe('Claude Code provider: status and connection test', () => {
  it('reports installation, version and subscription login', async () => {
    t = await ccApp();
    const st = await t.app.providerStatus(true);
    expect(st.provider).toBe('claude-code');
    expect(st.configured).toBe(true);
    expect(st.credentialSource).toBe('claude-code');
    expect(st.claudeCode).toMatchObject({ found: true, version: '2.1.300', loggedIn: true, authMethod: 'claude.ai', email: 'me@example.com' });
    const tested = await t.app.testProvider();
    expect(tested.lastCheck?.ok).toBe(true);
    expect(tested.lastCheck?.message).toMatch(/Connected through Claude Code 2.1.300/);
  });

  it('explains how to sign in when Claude Code is logged out', async () => {
    t = await ccApp();
    process.env.CLAUDE_CONFIG_DIR = '/tmp/logged-out';
    const st = await t.app.providerStatus(true);
    expect(st.configured).toBe(false);
    expect(st.claudeCode?.message).toMatch(/run `claude`, and sign in/);
    expect((await t.app.testProvider()).lastCheck?.ok).toBe(false);
  });

  it('offers model aliases instead of API model ids', async () => {
    t = await ccApp();
    const models = await t.app.provider.listModels();
    expect(models.map((m) => m.id)).toEqual(['', 'sonnet', 'opus', 'haiku']);
  });
});

describe('Claude Code agent runs', () => {
  it('streams a response and locks Claude Code down to FRIDAY’s tools', async () => {
    t = await ccApp();
    const { conversationId, runId, done } = await run(t.app, 'MODE:chat say hello');
    await done;
    expect(finished(t.events, runId)?.status).toBe('complete');
    const deltas = t.events.filter((e) => e.type === 'text_delta').map((e) => (e as { text: string }).text).join('');
    expect(deltas).toBe('Hello from Claude Code.');
    expect(t.app.conversations.messages(conversationId)[1]!.text).toBe('Hello from Claude Code.');

    const inv = lastInvocation(t.app);
    const arg = (f: string) => inv.argv[inv.argv.indexOf(f) + 1];
    expect(inv.argv).toContain('-p');
    expect(arg('--output-format')).toBe('stream-json');
    expect(arg('--tools')).toBe(''); // all built-in tools disabled
    expect(inv.argv).toContain('--strict-mcp-config');
    expect(arg('--allowedTools')).toBe('mcp__friday__*');
    expect(arg('--permission-prompts')).toBe('none');
    expect(inv.argv).toContain('--no-session-persistence');
    expect(arg('--max-turns')).toBe('40');
    expect(inv.envKeys).not.toContain('ANTHROPIC_API_KEY'); // subscription login, never the API key
    expect(inv.envKeys).toContain('CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT');
    expect(inv.prompt).toContain('<friday_context>');
    expect(inv.prompt).toContain('<current_request>\nMODE:chat say hello\n</current_request>');
    expect(inv.systemPrompt).toContain('# SOUL');
    expect(inv.systemPrompt).toContain('mcp__friday__plan_task');
    // The temporary system prompt file is removed after the run.
    expect(existsSync(arg('--system-prompt-file'))).toBe(false);
  });

  it('executes tool calls through FRIDAY’s registry, permissions and approvals', async () => {
    t = await ccApp();
    const { conversationId, runId, done } = await run(t.app, 'MODE:tools create a file and install a package');
    const approval = await waitFor(() => t!.events.find((e): e is Extract<AgentEvent, { type: 'approval_requested' }> => e.type === 'approval_requested'));
    expect(approval.approval.summary).toMatch(/npm install left-pad/);
    t.app.approvals.resolve(approval.approval.id, false);
    await done;
    expect(finished(t.events, runId)?.status).toBe('complete');

    expect(readFileSync(path.join(t.app.workspaceDir(), 'cc', 'hello.txt'), 'utf8')).toBe('written via the bridge');
    const msg = t.app.conversations.messages(conversationId)[1]!;
    expect(msg.text).toMatch(/Tools available: \d+\. write_file ok=true\. install: The user denied this action/);
    expect(msg.tools!.map((a) => `${a.tool}:${a.status}`)).toEqual(['write_file:succeeded', 'run_command:denied']);
    const task = t.app.tasks.get(msg.taskId!);
    expect(task.status).toBe('completed');
    expect(task.finalReport).toMatch(/created: `.*cc\/hello\.txt`/);
    expect(t.app.activity.list({ taskId: task.id, limit: 100 }).some((l) => l.action === 'approval.denied')).toBe(true);
  });

  it('stops Claude Code and the running tool when the user cancels', async () => {
    t = await ccApp();
    const { conversationId, runId, done } = await run(t.app, 'MODE:sleep wait');
    const approval = await waitFor(() => t!.events.find((e): e is Extract<AgentEvent, { type: 'approval_requested' }> => e.type === 'approval_requested'));
    t.app.approvals.resolve(approval.approval.id, true);
    await waitFor(() => t!.events.find((e) => e.type === 'tool_started' && e.activity.status === 'running'));
    const started = Date.now();
    t.app.engine.stop(runId);
    await done;
    expect(Date.now() - started).toBeLessThan(8000);
    expect(finished(t.events, runId)?.status).toBe('cancelled');
    const msg = t.app.conversations.messages(conversationId)[1]!;
    expect(msg.tools![0]!.status).toBe('cancelled');
  });

  it('maps login, usage-limit, turn-limit and version failures to actionable errors', async () => {
    t = await ccApp();
    const cases: Array<[string, string, RegExp]> = [
      ['MODE:auth', 'credentials', /not signed in/],
      ['MODE:limit', 'rate_limit', /usage limit/],
      ['MODE:maxturns', 'internal', /Stopped after 40 turns/],
      ['MODE:crash', 'config', /does not support the options/],
    ];
    for (const [prompt, category, message] of cases) {
      const { runId, done } = await run(t.app, prompt);
      await done;
      const err = finished(t.events, runId)?.error;
      expect(err?.category, prompt).toBe(category);
      expect(err?.message, prompt).toMatch(message);
    }
  });

  it('fails clearly when Claude Code is not installed', async () => {
    const d = tempDir('friday-cc-missing-');
    const events: AgentEvent[] = [];
    const app = await FridayApp.create({ dataDir: path.join(d.dir, 'FRIDAY'), appVersion: 'test', credentials: new MemoryCredentialStore(), emit: (e) => events.push(e), claudeCodeBinary: '/nonexistent/claude', fileLogging: false });
    t = { app, events, cleanup: async () => (await app.close(), d.cleanup()) };
    await app.settings.update({ ai: { provider: 'claude-code' } });
    const { runId, done } = await run(app, 'hello');
    await done;
    expect(finished(events, runId)?.error?.message).toMatch(/Could not start Claude Code/);
  });
});

describe('tool bridge security', () => {
  it('rejects requests without the per-run token or with a foreign Host header', async () => {
    const bridge = await startToolBridge({ tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object' } }], callTool: async () => ({ content: 'x', isError: false }) });
    try {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } });
      const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
      expect((await fetch(bridge.url, { method: 'POST', body, headers })).status).toBe(401);
      expect((await fetch(bridge.url, { method: 'POST', body, headers: { ...headers, authorization: 'Bearer wrong' } })).status).toBe(401);
      const ok = await fetch(bridge.url, { method: 'POST', body, headers: { ...headers, authorization: `Bearer ${bridge.token}` } });
      expect(ok.status).toBe(200);
      expect(new URL(bridge.url).hostname).toBe('127.0.0.1');
    } finally {
      await bridge.close();
    }
  });
});

describe('helpers', () => {
  it('enables only web tools when web research is on', () => {
    const args = claudeCodeArgs({ mcpConfig: '{}', maxTurns: 5, webResearch: true, systemPromptFile: '/tmp/x' });
    expect(args[args.indexOf('--tools') + 1]).toBe('WebSearch,WebFetch');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__friday__*,WebSearch,WebFetch');
  });

  it('classifies unknown failures as retryable provider errors', () => {
    expect(mapClaudeCodeError('something odd', null)).toMatchObject({ category: 'provider', retryable: true });
    const credits = mapClaudeCodeError('Fable 5.1 requires usage credits. Switch to another model, or manage usage credits at https://claude.ai/settings/usage to continue.', null);
    expect(credits.category).toBe('config');
    expect(credits.message).toContain('“Fable 5.1” model');
    expect(credits.message).toContain('out of usage credits');
    expect(credits.suggestedAction).toMatch(/Settings → AI/);
  });

  it('renders history as a bounded transcript', () => {
    const p = claudeCodePrompt([{ role: 'user', content: [{ type: 'text', text: 'hi' }] }, { role: 'assistant', content: [{ type: 'text', text: 'hello' }] }], '<friday_context>x</friday_context>', 'next', '');
    expect(p).toBe('<conversation_history>\nUser: hi\n\nFRIDAY: hello\n</conversation_history>\n\n<friday_context>x</friday_context>\n\n<current_request>\nnext\n</current_request>');
  });
});

describe('Engineering Mode agents on Claude Code', () => {
  it('each agent is its own Claude Code process with role-limited FRIDAY tools, running in parallel', async () => {
    t = await ccApp();
    const r = await run(t.app, '/friday-review MODE:delegate review my change');
    await r.done;
    const dir = path.join(t.app.paths.root, 'runtime', 'claude-code');
    const rev = JSON.parse(readFileSync(path.join(dir, 'agent-REVIEWER.json'), 'utf8'));
    const sec = JSON.parse(readFileSync(path.join(dir, 'agent-SECURITY.json'), 'utf8'));
    // Both processes were alive at the same time.
    expect(rev.started).toBeLessThan(sec.ended);
    expect(sec.started).toBeLessThan(rev.ended);
    // Read-only roles: no write tools on the bridge, and a write attempt fails.
    expect(rev.tools).toContain('read_file');
    expect(rev.tools).not.toContain('write_file');
    expect(rev.tools).not.toContain('delegate_agents');
    expect(rev.write.isError).toBe(true);
    expect(existsSync(path.join(t.app.workspaceDir(), 'cc', 'agent.txt'))).toBe(false);
    const s = t.app.engineering.list()[0]!;
    expect(s.agents.map((a) => [a.role, a.status, a.parallel])).toEqual([
      ['reviewer', 'done', true],
      ['security', 'done', true],
    ]);
    expect(s.findings.map((f) => f.title).sort()).toEqual(['REVIEWER finding', 'SECURITY finding']);
  }, 30_000);
});

describe('claude.ai connectors through Claude Code', () => {
  it('Claude Code asks FRIDAY before every connector call: reads pass, writes need approval, the rest is denied', async () => {
    const d = tempDir('friday-cc-conn-');
    const events: AgentEvent[] = [];
    const app = await FridayApp.create({
      dataDir: path.join(d.dir, 'FRIDAY'),
      appVersion: 'test',
      credentials: new MemoryCredentialStore(),
      emit: (e) => events.push(e),
      claudeCodeBinary: FAKE,
      fileLogging: false,
      connectors: { claudeJson: path.join(d.dir, 'none.json'), listClaudeAi: async () => ['claude.ai Atlassian'] },
    });
    t = { app, events, cleanup: async () => (await app.close(), d.cleanup()) };
    await app.settings.update({ ai: { provider: 'claude-code' } });

    // Without an enabled connector Claude Code stays locked to FRIDAY's tools.
    await (await run(app, 'MODE:chat hi')).done;
    expect(lastInvocation(app).argv).toContain('--strict-mcp-config');

    await app.connectors.discover();
    await app.connectors.setEnabled('claude.ai:claude.ai Atlassian', true);
    const r = await run(app, 'MODE:connector comment on PROJ-1');
    const req = await waitFor(() => events.find((e): e is Extract<AgentEvent, { type: 'approval_requested' }> => e.type === 'approval_requested'));
    expect(req.approval.summary).toContain('claude.ai Atlassian: addCommentToJiraIssue');
    expect(req.approval.reason).toContain('Changes in an external service always require approval');
    expect(req.approval.risk).toBe('external');
    app.approvals.resolve(req.approval.id, true);
    await r.done;

    const argv = lastInvocation(app).argv as string[];
    expect(argv).not.toContain('--strict-mcp-config');
    expect(argv[argv.indexOf('--permission-prompt-tool') + 1]).toBe('mcp__friday__connector_permission');
    expect(argv[argv.indexOf('--allowedTools') + 1]).toBe('mcp__friday__*');
    const reply = app.conversations.messages(r.conversationId).at(-1)!.text;
    expect(reply).toContain('read=allow write=allow other=deny builtin=deny');
    // Both allowed connector calls are in the task's log; the read needed no approval.
    const tools = app.db.prepare("SELECT tool, status FROM tool_executions WHERE tool LIKE 'mcp__claude_ai_%' ORDER BY rowid").all() as Array<{ tool: string; status: string }>;
    expect(tools).toEqual([
      { tool: 'mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql', status: 'succeeded' },
      { tool: 'mcp__claude_ai_Atlassian__addCommentToJiraIssue', status: 'succeeded' },
    ]);
    expect(events.filter((e) => e.type === 'approval_requested')).toHaveLength(1);
  }, 30_000);
});
