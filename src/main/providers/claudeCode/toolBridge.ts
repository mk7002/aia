import { randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { ToolSpec } from '../types';

export const BRIDGE_SERVER_NAME = 'friday';

export interface BridgeCallResult {
  content: string;
  isError: boolean;
}

export interface ToolBridgeOptions {
  tools: ToolSpec[];
  /** Executes one tool call through FRIDAY's registry (validation, permissions, approvals, logging). */
  callTool: (name: string, input: unknown, signal: AbortSignal) => Promise<BridgeCallResult>;
}

export interface ToolBridge {
  url: string;
  token: string;
  /** --mcp-config JSON for Claude Code. */
  mcpConfig(): string;
  close(): Promise<void>;
}

/**
 * A private MCP server, one per agent run, that exposes FRIDAY's tools to Claude Code.
 * It listens only on 127.0.0.1 on a random port, requires a random bearer token, and
 * rejects any Host header other than its own address (DNS rebinding protection). Tool calls run through FRIDAY's own
 * registry, so Claude Code gains no capability FRIDAY's permission engine would not grant.
 */
export async function startToolBridge(opts: ToolBridgeOptions): Promise<ToolBridge> {
  const token = randomBytes(32).toString('hex');
  const expected = Buffer.from(`Bearer ${token}`);

  const mcp = new Server({ name: BRIDGE_SERVER_NAME, version: '1.0.0' }, { capabilities: { tools: {} } });
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: opts.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as { type: 'object'; [k: string]: unknown } })),
  }));
  mcp.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const res = await opts.callTool(req.params.name, req.params.arguments ?? {}, extra.signal);
    return { content: [{ type: 'text', text: res.content }], isError: res.isError };
  });

  let port = 0;
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomBytes(16).toString('hex'),
    enableJsonResponse: true,
  });
  await mcp.connect(transport);

  const server = http.createServer((req, res) => {
    const auth = Buffer.from(String(req.headers.authorization ?? ''));
    const authorized = auth.length === expected.length && timingSafeEqual(auth, expected);
    const host = String(req.headers.host ?? '');
    if (!authorized || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) || !req.url?.startsWith('/mcp')) {
      res.writeHead(authorized ? 404 : 401).end();
      return;
    }
    transport.handleRequest(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
  });
  server.requestTimeout = 0; // tool calls may wait on user approval
  server.headersTimeout = 60_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  port = (server.address() as AddressInfo).port;

  const url = `http://127.0.0.1:${port}/mcp`;
  return {
    url,
    token,
    mcpConfig: () => JSON.stringify({ mcpServers: { [BRIDGE_SERVER_NAME]: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }),
    async close() {
      await transport.close().catch(() => undefined);
      await mcp.close().catch(() => undefined);
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
