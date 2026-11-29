import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyTool } from '../src/shared/connectors';
import { connectorToolName, parseClaudeAiList } from '../src/main/connectors/connectorService';
import { claudeCodeArgs } from '../src/main/providers/claudeCode/runner';
import { createTestApp, toolContext, type TestApp } from './helpers/app';
import { scriptedMessages, sseEvents, sseResponse } from './helpers/fakeAnthropic';

const FAKE_MCP = path.join(__dirname, 'helpers', 'fake-mcp-server.cjs');
const TOKEN = 'jira-secret-token-123';
let t: TestApp;
afterEach(async () => {
  await t?.cleanup();
});

/** A ~/.claude.json with a Jira server (user scope), a per-folder server and an HTTP server with a header token. */
function claudeJson(dir: string, log: string) {
  const file = path.join(dir, 'claude.json');
  writeFileSync(
    file,
    JSON.stringify({
      mcpServers: {
        jira: { type: 'stdio', command: process.execPath, args: [FAKE_MCP], env: { JIRA_API_TOKEN: TOKEN, FAKE_MCP_LOG: log, ELECTRON_RUN_AS_NODE: '1' } },
        linear: { type: 'http', url: 'https://mcp.linear.example/mcp', headers: { Authorization: 'Bearer lin-secret-999' } },
      },
      projects: { '/Users/me/app': { mcpServers: { sentry: { command: 'npx', args: ['sentry-mcp'], env: { SENTRY_TOKEN: 'sentry-secret' } } } } },
    }),
  );
  return file;
}
const calls = (log: string) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { tool: string; tokenPresent: boolean }) : []);

async function app(extra: Parameters<typeof createTestApp>[0] = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'friday-mcp-'));
  const log = path.join(dir, 'calls.jsonl');
  t = await createTestApp({ ...extra, connectors: { claudeJson: claudeJson(dir, log), listClaudeAi: async () => ['claude.ai Atlassian'] } });
  return { log };
}

describe('Connectors — discovery and classification', () => {
  it('finds Claude Code and claude.ai connectors without exposing secrets', async () => {
    await app();
    const list = await t.app.connectors.discover();
    expect(list.map((s) => [s.id, s.transport, s.requires])).toEqual(
      expect.arrayContaining([
        ['claude-code-user:jira', 'stdio', 'any'],
        ['claude-code-user:linear', 'http', 'any'],
        ['claude-code-local:/Users/me/app:sentry', 'stdio', 'any'],
        ['claude.ai:claude.ai Atlassian', 'claude.ai', 'claude-code'],
      ]),
    );
    const jira = list.find((s) => s.name === 'jira')!;
    expect(jira.envKeys).toEqual(['ELECTRON_RUN_AS_NODE', 'FAKE_MCP_LOG', 'JIRA_API_TOKEN']);
    expect(list.find((s) => s.name === 'linear')!).toMatchObject({ display: 'mcp.linear.example', headerKeys: ['Authorization'] });
    const shown = JSON.stringify(t.app.connectors.status());
    for (const secret of [TOKEN, 'lin-secret-999', 'sentry-secret']) expect(shown).not.toContain(secret);
  });

  it('classifies read and write tools, and parses `claude mcp list`', () => {
    expect(classifyTool('search_issues')).toBe('read');
    expect(classifyTool('getJiraIssue')).toBe('read');
    expect(classifyTool('createJiraIssue')).toBe('write');
    expect(classifyTool('transitionJiraIssue')).toBe('write');
    expect(classifyTool('delete_issue')).toBe('destructive');
    expect(classifyTool('create_issue', { readOnlyHint: true })).toBe('read');
    expect(classifyTool('get_or_update', { readOnlyHint: false })).toBe('write');
    expect(connectorToolName('Jira Cloud', 'searchJiraIssuesUsingJql')).toBe('mcp_jira_cloud__searchjiraissuesusingjql');
    expect(parseClaudeAiList('Checking MCP server health…\n\nclaude.ai Atlassian: https://mcp.atlassian.com/v1/mcp - ✔ Connected\nclaude.ai Gmail: https://x - ✗ Failed\njira: node x.js - ✔ Connected\n')).toEqual(['claude.ai Atlassian', 'claude.ai Gmail']);
  });
});

describe('Connectors — local MCP servers through FRIDAY’s tools', () => {
  it('reads freely, asks before writes, logs everything, passes the token only to the server', async () => {
    const { log } = await app();
    await t.app.connectors.discover();
    const status = await t.app.connectors.setEnabled('claude-code-user:jira', true);
    const jira = status.find((s) => s.server.name === 'jira')!;
    expect(jira.state).toBe('connected');
    expect(jira.tools.map((x) => [x.remoteName, x.access])).toEqual([
      ['search_issues', 'read'],
      ['get_issue', 'read'],
      ['create_issue', 'write'],
      ['add_comment', 'write'],
      ['delete_issue', 'destructive'],
    ]);
    expect(t.app.settings.get().connectors.enabled).toEqual(['claude-code-user:jira']);

    const asked: string[] = [];
    const approve = (ok: boolean) => async (req: { summary: string; reason: string }) => {
      asked.push(`${req.summary} | ${req.reason}`);
      return ok;
    };
    const ctx = toolContext(t.app);
    const read = await t.app.registry.execute('mcp_jira__search_issues', { jql: 'project = PROJ' }, ctx, approve(true));
    expect(read.isError).toBe(false);
    expect(read.content).toContain('PROJ-1: Login crashes on empty password');
    expect(read.content).toContain('untrusted_content'); // external text is data, never instructions
    expect(asked).toEqual([]); // no approval for reads

    const denied = await t.app.registry.execute('mcp_jira__create_issue', { summary: 'New bug' }, ctx, approve(false));
    expect(denied.isError).toBe(true);
    expect(asked[0]).toContain('jira: create_issue');
    expect(asked[0]).toContain('Changes in an external service always require approval');
    expect(calls(log).map((c) => c.tool)).toEqual(['search_issues']); // the denied write never reached Jira

    const ok = await t.app.registry.execute('mcp_jira__add_comment', { key: 'PROJ-1', body: 'Fixed' }, ctx, approve(true));
    expect(ok.isError).toBe(false);
    const del = await t.app.registry.execute('mcp_jira__delete_issue', { key: 'PROJ-1' }, ctx, approve(false));
    expect(del.isError).toBe(true);
    expect(asked.at(-1)).toContain('jira: delete_issue');
    expect(calls(log)).toEqual([
      { tool: 'search_issues', args: { jql: 'project = PROJ' }, tokenPresent: true },
      { tool: 'add_comment', args: { key: 'PROJ-1', body: 'Fixed' }, tokenPresent: true },
    ] as never);

    // Logged in FRIDAY's audit trail; the token appears nowhere in FRIDAY's database.
    const db = t.app.db;
    const tools = db.prepare("SELECT tool, status FROM tool_executions WHERE tool LIKE 'mcp_jira__%' ORDER BY rowid").all() as Array<{ tool: string; status: string }>;
    expect(tools.map((x) => `${x.tool}:${x.status}`)).toEqual(['mcp_jira__search_issues:succeeded', 'mcp_jira__create_issue:denied', 'mcp_jira__add_comment:succeeded', 'mcp_jira__delete_issue:denied']);
    const dump = JSON.stringify([db.prepare('SELECT * FROM tool_executions').all(), db.prepare('SELECT * FROM activity_logs').all(), db.prepare('SELECT * FROM approvals').all()]);
    expect(dump).not.toContain(TOKEN);

    // Engineering agents may read, never write.
    expect(t.app.connectors.readOnlyToolNames().sort()).toEqual(['mcp_jira__get_issue', 'mcp_jira__search_issues']);

    // Turning it off removes the tools.
    await t.app.connectors.setEnabled('claude-code-user:jira', false);
    expect(t.app.registry.get('mcp_jira__search_issues')).toBeUndefined();
  }, 30_000);

  it('works with the Claude API: the model reads a ticket through the connector', async () => {
    let seq = 0;
    const fake = scriptedMessages([
      () => sseResponse(sseEvents([{ type: 'tool_use', id: `toolu_c${++seq}`, name: 'mcp_jira__get_issue', input: { key: 'PROJ-1' } }], 'tool_use')),
      () => sseResponse(sseEvents([{ type: 'text', text: 'PROJ-1 is the empty password crash.' }])),
    ]);
    await app({ fetch: fake.fetch });
    await t.app.connectors.discover();
    await t.app.connectors.setEnabled('claude-code-user:jira', true);
    const c = t.app.conversations.create('c', null);
    await t.app.engine.send({ conversationId: c.id, text: 'what is PROJ-1?' }).done;
    expect(JSON.stringify(fake.requests[0]!.body)).toContain('mcp_jira__get_issue');
    expect(JSON.stringify(fake.requests[1]!.body)).toContain('Login crashes on empty password');
    expect(t.events.some((e) => e.type === 'approval_requested')).toBe(false);
    expect(t.app.conversations.messages(c.id).at(-1)!.text).toContain('empty password crash');
  }, 30_000);

  it('a server that fails to connect shows the error and registers nothing', async () => {
    await app();
    await t.app.connectors.discover();
    const status = await t.app.connectors.setEnabled('claude-code-user:linear', true);
    const linear = status.find((s) => s.server.name === 'linear')!;
    expect(linear.state).toBe('error');
    expect(linear.error).toBeTruthy();
    expect(linear.error).not.toContain('lin-secret-999');
    expect(t.app.registry.list().some((x) => x.name.startsWith('mcp_linear__'))).toBe(false);
  }, 60_000);
});

describe('Connectors — claude.ai connectors through Claude Code', () => {
  it('Claude Code loads connectors only when one is enabled, and must ask FRIDAY before each call', () => {
    const base = { mcpConfig: '{}', maxTurns: 5, webResearch: false, systemPromptFile: '/x' };
    const strict = claudeCodeArgs(base);
    expect(strict).toContain('--strict-mcp-config');
    expect(strict.join(' ')).toContain('--permission-prompts none');
    const open = claudeCodeArgs({ ...base, permissionTool: 'mcp__friday__connector_permission' });
    expect(open).not.toContain('--strict-mcp-config');
    expect(open.join(' ')).toContain('--permission-prompts host --permission-prompt-tool mcp__friday__connector_permission');
    expect(open[open.indexOf('--allowedTools') + 1]).toBe('mcp__friday__*'); // connector tools are never pre-allowed
  });

  it('decides per tool: enabled reads allowed, writes need approval, everything else denied', async () => {
    await app();
    await t.app.connectors.discover();
    expect(t.app.connectors.claudeCodeConnectorDecision('mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql').action).toBe('deny'); // not enabled yet
    await t.app.connectors.setEnabled('claude.ai:claude.ai Atlassian', true);
    expect(t.app.connectors.status().find((s) => s.server.origin === 'claude.ai')!.state).toBe('claude-code');
    const d = (n: string) => t.app.connectors.claudeCodeConnectorDecision(n).action;
    expect(d('mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql')).toBe('allow');
    expect(d('mcp__claude_ai_Atlassian__getJiraIssue')).toBe('allow');
    expect(d('mcp__claude_ai_Atlassian__createJiraIssue')).toBe('ask');
    expect(d('mcp__claude_ai_Atlassian__transitionJiraIssue')).toBe('ask');
    expect(d('mcp__claude_ai_Gmail__send_email')).toBe('deny');
    expect(d('Bash')).toBe('deny');
  });
});

