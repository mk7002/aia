#!/usr/bin/env node
// Fake `claude` CLI for tests. Mimics `--version`, `auth status`, the JSON probe, and
// `-p --output-format stream-json` runs that call FRIDAY's tools over MCP.
// Behaviour for stream runs is selected by a "MODE:<name>" marker in the prompt;
// login state by the basename of CLAUDE_CONFIG_DIR ("logged-out" => not logged in).
const fs = require('node:fs');
const path = require('node:path');

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
const configMode = path.basename(process.env.CLAUDE_CONFIG_DIR || 'default');

if (argv[0] === '--version') {
  console.log('2.1.300 (Claude Code)');
  process.exit(0);
}
if (argv[0] === 'auth' && argv[1] === 'status') {
  if (configMode === 'logged-out') {
    console.log(JSON.stringify({ loggedIn: false, authMethod: 'none' }));
    process.exit(1);
  }
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'me@example.com' }));
  process.exit(0);
}

// Shape captured from Claude Code 2.1.316 (utilization is a 0–1 fraction; resetsAt is unix seconds).
const rateLimitEvent = (used5h, used7d) => ({
  type: 'rate_limit_event',
  rate_limit_info: {
    status: used5h >= 1 ? 'rejected' : used5h >= 0.9 ? 'allowed_warning' : 'allowed',
    resetsAt: 1900000000,
    rateLimitType: 'five_hour',
    utilization: used5h,
    unifiedWindows: { five_hour: { utilization: used5h, resetsAt: 1900000000, status: 'allowed' }, seven_day: { utilization: used7d, resetsAt: 1900500000, status: 'allowed' } },
    overageEnabled: false,
  },
  uuid: 'rl',
  session_id: 'sess_test',
});

async function main() {
  const inlinePrompt = flag('-p');
  if (flag('--output-format') === 'stream-json' && inlinePrompt && !inlinePrompt.startsWith('--')) {
    // One-shot limits check: tiny prompt passed as an argument.
    if (configMode === 'no-limits') {
      out({ type: 'result', subtype: 'success', is_error: false, result: 'OK' });
      return;
    }
    out({ type: 'system', subtype: 'init', model: 'claude-haiku-test', session_id: 'sess_test' });
    out(rateLimitEvent(0.42, 0.18));
    out({ type: 'result', subtype: 'success', is_error: false, result: 'OK', session_id: 'sess_test' });
    return;
  }
  if (flag('--output-format') === 'json' && flag('--json-schema')) {
    // Structured output (memory distillation). Records the call so tests can check the flags.
    const prompt = flag('-p') || '';
    fs.appendFileSync(path.join(process.cwd(), 'structured-calls.jsonl'), JSON.stringify({ argv, envKeys: Object.keys(process.env) }) + '\n');
    if (prompt.includes('MODE:limit')) {
      out({ type: 'result', subtype: 'success', is_error: true, result: "Claude AI usage limit reached|1900000000" });
      process.exit(1);
    }
    const memories = prompt.includes('pnpm') ? [{ kind: 'preference', content: 'Prefers pnpm over npm for JavaScript projects.' }, { kind: 'fact', content: 'Works on a Rust CLI called ferrite.' }] : [];
    out({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { memories } });
    return;
  }
  if (flag('--output-format') === 'json') {
    out({ type: 'result', subtype: 'success', is_error: false, result: 'OK' });
    return;
  }
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  fs.writeFileSync(
    path.join(process.cwd(), 'last-invocation.json'),
    JSON.stringify({ argv, envKeys: Object.keys(process.env), prompt, systemPrompt: fs.readFileSync(flag('--system-prompt-file'), 'utf8') }),
  );
  const mode = (/MODE:(\w+)/.exec(prompt) || [])[1] || 'chat';
  const session = { session_id: 'sess_test', uuid: 'u' };
  const mcp = JSON.parse(flag('--mcp-config')).mcpServers.friday;

  out(rateLimitEvent(0.61, 0.25));
  out({ type: 'system', subtype: 'init', model: 'claude-sonnet-test', mcp_servers: [{ name: 'friday', status: 'connected' }], ...session });
  const say = (text) => {
    out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, ...session });
    for (const part of text.match(/.{1,6}/gs) || []) out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } }, ...session });
    out({ type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text }] }, ...session });
  };
  const result = (extra) => out({ type: 'result', subtype: 'success', is_error: false, result: '', usage: { input_tokens: 120, output_tokens: 30 }, permission_denials: [], ...session, ...extra });

  const connect = async () => {
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
    const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const client = new Client({ name: 'fake-claude', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: mcp.headers } }));
    return client;
  };
  const call = async (client, name, args) => {
    out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't', name: `mcp__friday__${name}`, input: {} } }, ...session });
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 600000 });
    return { text: r.content.map((c) => c.text).join(''), isError: !!r.isError };
  };

  switch (mode) {
    case 'chat':
      say('Hello from Claude Code.');
      result({ result: 'Hello from Claude Code.' });
      break;
    case 'tools': {
      const client = await connect();
      const tools = (await client.listTools()).tools.map((t) => t.name);
      const write = await call(client, 'write_file', { path: 'cc/hello.txt', content: 'written via the bridge' });
      const install = await call(client, 'run_command', { program: 'npm', args: ['install', 'left-pad'] });
      say(`Tools available: ${tools.length}. write_file ok=${!write.isError}. install: ${install.text.slice(0, 80)}`);
      await client.close();
      result({});
      break;
    }
    case 'sleep': {
      const client = await connect();
      await call(client, 'run_command', { program: 'sleep', args: ['30'] });
      say('should not get here');
      result({});
      break;
    }
    case 'delegate': {
      // The orchestrator delegates to two read-only agents (each a separate fake claude process).
      const client = await connect();
      const r = await call(client, 'delegate_agents', {
        agents: [
          { role: 'reviewer', brief: 'MODE:agent Review the change for bugs please.' },
          { role: 'security', brief: 'MODE:agent Security review of the change please.' },
        ],
      });
      say(`Delegated. ${r.text.slice(0, 120)}`);
      await client.close();
      result({});
      break;
    }
    case 'agent': {
      const client = await connect();
      const tools = (await client.listTools()).tools.map((t) => t.name).sort();
      const started = Date.now();
      await new Promise((res) => setTimeout(res, 600));
      const write = await call(client, 'write_file', { path: 'cc/agent.txt', content: 'should be refused' }).catch((e) => ({ text: String(e), isError: true }));
      const role = /You are the (\w+) agent/.exec(fs.readFileSync(flag('--system-prompt-file'), 'utf8'))[1];
      fs.writeFileSync(path.join(process.cwd(), `agent-${role}.json`), JSON.stringify({ tools, started, ended: Date.now(), write }));
      say(`${role} report.\n\`\`\`findings\n[{"severity":"low","title":"${role} finding","file":"a.ts","line":3,"detail":"d"}]\n\`\`\``);
      await client.close();
      result({});
      break;
    }
    case 'connector': {
      // Simulates Claude Code using a claude.ai connector: before each connector tool it asks the
      // --permission-prompt-tool (FRIDAY's bridge) and reports the decision.
      const client = await connect();
      const permTool = flag('--permission-prompt-tool').replace('mcp__friday__', '');
      const ask = async (tool_name, input) => JSON.parse((await call(client, permTool, { tool_name, input, tool_use_id: 'tu' })).text);
      const read = await ask('mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql', { jql: 'project = PROJ' });
      const write = await ask('mcp__claude_ai_Atlassian__addCommentToJiraIssue', { issueIdOrKey: 'PROJ-1', commentBody: 'Fixed in abc123' });
      const other = await ask('mcp__claude_ai_Gmail__send_email', { to: 'x@y.z' });
      const builtin = await ask('Bash', { command: 'rm -rf /' });
      say(`read=${read.behavior} write=${write.behavior} other=${other.behavior} builtin=${builtin.behavior}`);
      await client.close();
      result({});
      break;
    }
    case 'auth':
      out({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login', ...session });
      break;
    case 'limit':
      out({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 1, retry_delay_ms: 10, error_status: 429, error: 'rate_limit', ...session });
      out({ type: 'result', subtype: 'success', is_error: true, result: 'Claude AI usage limit reached', ...session });
      break;
    case 'maxturns':
      say('Partial progress.');
      out({ type: 'result', subtype: 'error_max_turns', is_error: true, result: '', ...session });
      break;
    case 'crash':
      process.stderr.write("error: unknown option '--permission-prompts'\n");
      process.exit(1);
  }
}

main().catch((err) => {
  process.stderr.write(String(err && err.stack ? err.stack : err));
  process.exit(1);
});
