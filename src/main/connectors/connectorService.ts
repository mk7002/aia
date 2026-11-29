import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { claudeCodeServerKey, classifyTool, type ConnectorServer, type ConnectorStatus, type ConnectorTool } from '@shared/connectors';
import type { FridayApp } from '../services/app';
import { FridayError } from '../core/errors';
import { redact } from '../core/redact';
import { truncate } from '../core/util';
import { runProcess, sanitizedEnv } from '../tools/processRunner';
import { defineTool, type AnyTool } from '../tools/types';

// MCP connectors. FRIDAY reuses the servers you set up for Claude Code:
//  - local servers (stdio / http with static headers) are started by FRIDAY itself and their tools
//    are registered in FRIDAY's tool registry, so every call goes through FRIDAY's permission
//    engine, approvals and activity log, with either AI provider;
//  - claude.ai connectors (signed in on claude.ai) can only be used by Claude Code. FRIDAY lets
//    Claude Code load them and answers its permission prompts (see claudeCodeConnectorDecision).
// Secrets in the configuration (env values, headers) are passed to the server process / request
// only; they are never returned to the UI, logged or stored by FRIDAY.

interface RawServer {
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

interface Discovered {
  server: ConnectorServer;
  raw: RawServer | null;
}

interface Live {
  client: Client;
  tools: ConnectorTool[];
}

export interface ConnectorDeps {
  /** ~/.claude.json (tests point this elsewhere). */
  claudeJson?: string;
  /** Lists claude.ai connectors (default: `claude mcp list`). */
  listClaudeAi?: () => Promise<string[]>;
}

const CALL_TIMEOUT_MS = 120_000;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
/** FRIDAY tool name for a connector tool, within the registry's 64-character limit. */
export const connectorToolName = (server: string, tool: string): string => `mcp_${slug(server).slice(0, 20)}__${slug(tool)}`.slice(0, 64);

/** Parse `claude mcp list` output for claude.ai connectors ("claude.ai Atlassian: https://… - ✔ Connected"). */
export function parseClaudeAiList(out: string): string[] {
  return [...out.matchAll(/^(claude\.ai [^:]+):\s/gm)].map((m) => m[1]!.trim());
}

export class ConnectorService {
  private discovered = new Map<string, Discovered>();
  private live = new Map<string, Live>();
  private errors = new Map<string, string>();
  private registered = new Map<string, string[]>();
  private claudeAiCache: { at: number; names: string[] } | null = null;

  constructor(
    private readonly app: FridayApp,
    private readonly deps: ConnectorDeps = {},
  ) {}

  private enabledIds(): string[] {
    return this.app.settings.get().connectors.enabled;
  }

  // ---------------------------------------------------------------- discovery

  async discover(opts: { refreshClaudeAi?: boolean } = {}): Promise<ConnectorServer[]> {
    const found = new Map<string, Discovered>();
    const add = (server: ConnectorServer, raw: RawServer | null) => found.set(server.id, { server, raw });
    const describe = (raw: RawServer) => {
      const transport: ConnectorServer['transport'] = raw.command ? 'stdio' : raw.type === 'sse' ? 'sse' : 'http';
      let display = raw.command ? path.basename(raw.command) : '';
      if (raw.url) {
        try {
          display = new URL(raw.url).host;
        } catch {
          display = 'invalid URL';
        }
      }
      return { transport, display, envKeys: Object.keys(raw.env ?? {}).sort(), headerKeys: Object.keys(raw.headers ?? {}).sort() };
    };

    const file = this.deps.claudeJson ?? path.join(os.homedir(), '.claude.json');
    const cfg = await fs
      .readFile(file, 'utf8')
      .then((t) => JSON.parse(t) as { mcpServers?: Record<string, RawServer>; projects?: Record<string, { mcpServers?: Record<string, RawServer> }> })
      .catch(() => null);
    for (const [name, raw] of Object.entries(cfg?.mcpServers ?? {}))
      add({ id: `claude-code-user:${name}`, name, origin: 'claude-code-user', folder: null, requires: 'any', ...describe(raw) }, raw);
    for (const [folder, p] of Object.entries(cfg?.projects ?? {}))
      for (const [name, raw] of Object.entries(p.mcpServers ?? {}))
        add({ id: `claude-code-local:${folder}:${name}`, name, origin: 'claude-code-local', folder, requires: 'any', ...describe(raw) }, raw);
    for (const p of this.app.projects.list()) {
      const mcp = await fs
        .readFile(path.join(p.path, '.mcp.json'), 'utf8')
        .then((t) => JSON.parse(t) as { mcpServers?: Record<string, RawServer> })
        .catch(() => null);
      for (const [name, raw] of Object.entries(mcp?.mcpServers ?? {}))
        add({ id: `project:${p.id}:${name}`, name, origin: 'project', folder: p.path, requires: 'any', ...describe(raw) }, raw);
    }
    for (const name of await this.claudeAiConnectors(opts.refreshClaudeAi))
      add({ id: `claude.ai:${name}`, name, origin: 'claude.ai', transport: 'claude.ai', display: 'claude.ai', envKeys: [], headerKeys: [], folder: null, requires: 'claude-code' }, null);
    this.discovered = found;
    return [...found.values()].map((d) => d.server);
  }

  private async claudeAiConnectors(refresh = false): Promise<string[]> {
    if (!refresh && this.claudeAiCache && Date.now() - this.claudeAiCache.at < 10 * 60_000) return this.claudeAiCache.names;
    let names: string[] = [];
    try {
      if (this.deps.listClaudeAi) names = await this.deps.listClaudeAi();
      else {
        const bin = await this.app.claudeCodeBinary();
        if (bin) {
          // Only reports which connectors exist and whether they respond; no model call.
          const r = await runProcess(bin, ['mcp', 'list'], { cwd: os.homedir(), timeoutMs: 45_000 });
          names = parseClaudeAiList(r.stdout);
        }
      }
    } catch {
      names = [];
    }
    this.claudeAiCache = { at: Date.now(), names };
    return names;
  }

  status(): ConnectorStatus[] {
    const enabled = new Set(this.enabledIds());
    return [...this.discovered.values()].map(({ server }) => {
      const on = enabled.has(server.id);
      const live = this.live.get(server.id);
      return {
        server,
        enabled: on,
        state: !on ? 'off' : server.origin === 'claude.ai' ? 'claude-code' : live ? 'connected' : this.errors.has(server.id) ? 'error' : 'connecting',
        error: this.errors.get(server.id) ?? null,
        tools: live?.tools ?? [],
      };
    });
  }

  // ---------------------------------------------------------------- lifecycle

  /** Connect every enabled local server (claude.ai connectors need no connection from FRIDAY). */
  async start(): Promise<void> {
    // Nothing is scanned or started unless the user turned a connector on.
    if (!this.enabledIds().length) return;
    await this.discover().catch(() => undefined);
    await Promise.all(this.enabledIds().map((id) => this.connect(id).catch(() => undefined)));
  }

  async setEnabled(id: string, enabled: boolean): Promise<ConnectorStatus[]> {
    if (!this.discovered.has(id)) await this.discover();
    if (!this.discovered.has(id)) throw new FridayError('not_found', 'That connector was not found. Refresh the list.');
    const ids = new Set(this.enabledIds());
    if (enabled) ids.add(id);
    else ids.delete(id);
    await this.app.settings.update({ connectors: { enabled: [...ids] } });
    if (enabled) await this.connect(id).catch(() => undefined);
    else await this.disconnect(id);
    this.app.logger.info('system', enabled ? 'connector.enabled' : 'connector.disabled', `${enabled ? 'Enabled' : 'Disabled'} connector ${this.discovered.get(id)!.server.name}`);
    return this.status();
  }

  private async connect(id: string): Promise<void> {
    const d = this.discovered.get(id);
    if (!d || d.server.origin === 'claude.ai' || !d.raw) return;
    await this.disconnect(id);
    this.errors.delete(id);
    const raw = d.raw;
    const client = new Client({ name: 'friday', version: '1.0.0' });
    const transports: Array<() => Transport> = raw.command
      ? [() => new StdioClientTransport({ command: raw.command!, args: raw.args ?? [], env: sanitizedEnv(raw.env ?? {}), cwd: d.server.folder ?? os.homedir(), stderr: 'ignore' })]
      : [
          () => new StreamableHTTPClientTransport(new URL(raw.url!), { requestInit: { headers: raw.headers ?? {} } }),
          () => new SSEClientTransport(new URL(raw.url!), { requestInit: { headers: raw.headers ?? {} } }),
        ];
    let lastErr: unknown = null;
    for (const make of raw.type === 'sse' ? transports.slice(-1) : transports) {
      try {
        await withTimeout(client.connect(make()), 20_000, 'Timed out connecting');
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) {
      const msg = redact((lastErr as Error).message || String(lastErr));
      this.errors.set(id, /401|403|unauthori[sz]ed|oauth/i.test(msg) ? `${msg} — this server needs a sign-in FRIDAY can’t do; use it through Claude Code instead` : msg);
      this.app.logger.warn('system', 'connector.error', `Connector ${d.server.name} could not connect: ${msg}`);
      throw new FridayError('network', msg);
    }
    const listed = await client.listTools();
    const tools: ConnectorTool[] = [];
    const names: string[] = [];
    for (const t of listed.tools) {
      const name = connectorToolName(d.server.name, t.name);
      const access = classifyTool(t.name, t.annotations as { readOnlyHint?: boolean; destructiveHint?: boolean } | undefined);
      tools.push({ name, remoteName: t.name, description: truncate(t.description ?? '', 400), access });
      if (this.app.registry.get(name)) continue;
      this.app.registry.register(this.toolFor(d.server, client, t.name, name, t.description ?? '', t.inputSchema as Record<string, unknown>, access));
      names.push(name);
    }
    this.live.set(id, { client, tools });
    this.registered.set(id, names);
    this.app.logger.info('system', 'connector.connected', `Connector ${d.server.name} connected (${tools.length} tools)`);
  }

  private toolFor(server: ConnectorServer, client: Client, remote: string, name: string, description: string, schema: Record<string, unknown>, access: ConnectorTool['access']): AnyTool {
    return defineTool({
      name,
      description: `[${server.name} connector${access === 'read' ? ', read-only' : ', changes data in ' + server.name}] ${truncate(description, 900)}`,
      input: z.record(z.string(), z.unknown()),
      inputJsonSchema: schema && schema.type === 'object' ? schema : { type: 'object', properties: {} },
      output: z.unknown(),
      category: 'connector',
      // Reads run and are logged; writes always ask (mandatory, and never "Always allow").
      risk: access === 'read' ? 'read' : access === 'destructive' ? 'destructive' : 'external',
      timeoutMs: CALL_TIMEOUT_MS,
      summarize: (i) => `${server.name}: ${remote}${Object.keys(i).length ? ` ${truncate(JSON.stringify(i), 160)}` : ''}`,
      async execute(i, ctx) {
        const r = await client.callTool({ name: remote, arguments: i }, undefined, { signal: ctx.signal, timeout: CALL_TIMEOUT_MS });
        const text = (r.content as Array<{ type: string; text?: string }> | undefined)?.map((c) => (c.type === 'text' ? (c.text ?? '') : `[${c.type}]`)).join('\n') ?? JSON.stringify(r.structuredContent ?? r);
        return { content: text || '(no output)', isError: !!r.isError, untrusted: true, untrustedSource: `${server.name} connector` };
      },
    });
  }

  private async disconnect(id: string): Promise<void> {
    for (const name of this.registered.get(id) ?? []) this.app.registry.unregister(name);
    this.registered.delete(id);
    const live = this.live.get(id);
    this.live.delete(id);
    await live?.client.close().catch(() => undefined);
  }

  async stop(): Promise<void> {
    await Promise.all([...this.live.keys()].map((id) => this.disconnect(id)));
  }

  /** Read-only connector tools (offered to read-only Engineering agents). */
  readOnlyToolNames(): string[] {
    return [...this.live.values()].flatMap((l) => l.tools.filter((t) => t.access === 'read').map((t) => t.name));
  }

  // ---------------------------------------------------------------- claude.ai connectors via Claude Code

  /** Enabled claude.ai connectors: Claude Code may load these (FRIDAY still decides every call). */
  enabledClaudeAi(): ConnectorServer[] {
    const enabled = new Set(this.enabledIds());
    return [...this.discovered.values()].map((d) => d.server).filter((s) => s.origin === 'claude.ai' && enabled.has(s.id));
  }

  /**
   * Claude Code asks FRIDAY before each tool it isn't pre-allowed to use. Only tools of enabled
   * claude.ai connectors can pass: reads are allowed (and logged), anything else needs approval.
   */
  claudeCodeConnectorDecision(toolName: string): { action: 'allow' | 'ask' | 'deny'; server: ConnectorServer | null; access: ConnectorTool['access']; reason: string; remote: string } {
    const m = /^mcp__(.+?)__(.+)$/.exec(toolName);
    if (!m) return { action: 'deny', server: null, access: 'write', reason: `${toolName} is not available in FRIDAY.`, remote: toolName };
    const server = this.enabledClaudeAi().find((s) => claudeCodeServerKey(s.name) === m[1]);
    const access = classifyTool(m[2]!);
    if (!server) return { action: 'deny', server: null, access, reason: `The ${m[1]} connector isn’t enabled in FRIDAY (Settings → Connectors).`, remote: m[2]! };
    return access === 'read'
      ? { action: 'allow', server, access, reason: 'Read-only connector tool', remote: m[2]! }
      : { action: 'ask', server, access, reason: 'Changes in an external service always require approval', remote: m[2]! };
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}
