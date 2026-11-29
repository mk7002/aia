#!/usr/bin/env node
// A stand-in Jira MCP server (stdio) for connector tests. Records every call to $FAKE_MCP_LOG.
const fs = require('node:fs');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const log = (entry) => process.env.FAKE_MCP_LOG && fs.appendFileSync(process.env.FAKE_MCP_LOG, JSON.stringify(entry) + '\n');
const server = new Server({ name: 'fake-jira', version: '1.0.0' }, { capabilities: { tools: {} } });
const obj = (props) => ({ type: 'object', properties: props });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'search_issues', description: 'Search Jira issues with JQL', inputSchema: obj({ jql: { type: 'string' } }), annotations: { readOnlyHint: true } },
    { name: 'get_issue', description: 'Get one issue by key', inputSchema: obj({ key: { type: 'string' } }) },
    { name: 'create_issue', description: 'Create an issue', inputSchema: obj({ summary: { type: 'string' } }) },
    { name: 'add_comment', description: 'Comment on an issue', inputSchema: obj({ key: { type: 'string' }, body: { type: 'string' } }), annotations: { readOnlyHint: false } },
    { name: 'delete_issue', description: 'Delete an issue', inputSchema: obj({ key: { type: 'string' } }), annotations: { destructiveHint: true } },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  // The token must reach the server (it is never echoed back).
  log({ tool: req.params.name, args: req.params.arguments, tokenPresent: process.env.JIRA_API_TOKEN === 'jira-secret-token-123' });
  const text =
    req.params.name === 'search_issues'
      ? 'PROJ-1: Login crashes on empty password (Open)\nPROJ-2: Inbox slow (Done)'
      : req.params.name === 'get_issue'
        ? `${req.params.arguments.key}: Login crashes on empty password. Steps: leave the password empty and press Sign in.`
        : `${req.params.name} done`;
  return { content: [{ type: 'text', text }] };
});
server.connect(new StdioServerTransport());
