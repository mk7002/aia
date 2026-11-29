// External services connected through MCP (Jira, Linear, GitHub, …).

export type ConnectorOrigin =
  /** ~/.claude.json "mcpServers" (claude mcp add --scope user). */
  | 'claude-code-user'
  /** ~/.claude.json, per-folder servers (claude mcp add, default local scope). */
  | 'claude-code-local'
  /** .mcp.json in a project registered in FRIDAY. */
  | 'project'
  /** Connected in your Claude account on claude.ai; only Claude Code can use these. */
  | 'claude.ai';

export interface ConnectorServer {
  /** Stable id, e.g. "claude-code-user:jira" or "claude.ai:Atlassian". */
  id: string;
  name: string;
  origin: ConnectorOrigin;
  transport: 'stdio' | 'http' | 'sse' | 'claude.ai';
  /** What runs or where it connects (program name or host), never secrets. */
  display: string;
  /** Names of environment variables / headers it gets (values are never shown). */
  envKeys: string[];
  headerKeys: string[];
  /** For per-folder servers: the folder they belong to. */
  folder: string | null;
  /** Local servers work with any AI provider; claude.ai connectors only through Claude Code. */
  requires: 'any' | 'claude-code';
}

export interface ConnectorTool {
  /** FRIDAY tool name (mcp_<server>__<tool>) or the Claude Code name for claude.ai connectors. */
  name: string;
  remoteName: string;
  description: string;
  access: 'read' | 'write' | 'destructive';
}

export interface ConnectorStatus {
  server: ConnectorServer;
  enabled: boolean;
  state: 'off' | 'connecting' | 'connected' | 'error' | 'claude-code';
  error: string | null;
  tools: ConnectorTool[];
}

/** Tool names that read (search, get, list…) unless the server says otherwise. */
export const READ_TOOL_RE = /^(get|list|search|read|fetch|find|query|view|describe|lookup|show|retrieve|count|check|whoami|me$)/i;
export const DESTRUCTIVE_TOOL_RE = /^(delete|remove|destroy|drop|purge|archive|close|revoke|reset)/i;

export function classifyTool(remoteName: string, annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }): ConnectorTool['access'] {
  const bare = remoteName.replace(/^.*__/, '');
  if (annotations?.readOnlyHint === true) return 'read';
  if (annotations?.destructiveHint === true || DESTRUCTIVE_TOOL_RE.test(bare)) return 'destructive';
  if (annotations?.readOnlyHint === false) return 'write';
  return READ_TOOL_RE.test(bare) ? 'read' : 'write';
}

/** How Claude Code names an MCP server in tool names: "claude.ai Atlassian" → "claude_ai_Atlassian". */
export const claudeCodeServerKey = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, '_');
