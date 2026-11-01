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

async function main() {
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
