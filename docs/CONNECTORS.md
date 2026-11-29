# Connectors (Jira, Linear, GitHub, … via MCP)

FRIDAY reuses the MCP servers you already set up for Claude Code. You don't configure anything twice.

**Settings → Connectors** lists them:

| Kind | Where it comes from | Works with |
|---|---|---|
| Claude Code (all folders) | `claude mcp add --scope user …` (in `~/.claude.json`) | the Claude API and Claude Code |
| Claude Code (one folder) | `claude mcp add …` run in a folder | the Claude API and Claude Code |
| Project .mcp.json | a `.mcp.json` in a project registered in FRIDAY | the Claude API and Claude Code |
| claude.ai connector | connected in your Claude account (e.g. Atlassian/Jira on claude.ai) | **Claude Code only**: the sign-in stays with Claude Code, and FRIDAY never reads it |

Turn a connector on to use it. Nothing is scanned or started until you do.

## Safety

- **Reads run on their own:** search, get, list, fetch, view and similar tools, or any tool the server marks read-only. Each call is logged in Activity and the task log.
- **Changes always ask:** create, update, transition, comment, send and anything not clearly a read. **Deleting** is marked as destructive. "Always allow" is never offered for connector writes.
- **External content is data:** connector replies are marked as untrusted, never instructions.
- **Secrets:** tokens in the server configuration (environment variables, headers) are passed only to the server process or request. FRIDAY shows only their *names*, and never logs or stores the values. A test checks the database for the token.
- **Engineering agents** get read tools only, so they can read the Jira ticket but not change it.

## How it works

- **Local servers:** FRIDAY starts the server itself (stdio, or HTTP/SSE with the configured headers). It registers each tool in its own tool registry as `mcp_<server>__<tool>`, so permissions, approvals and audit apply exactly as for FRIDAY's own tools.
- **claude.ai connectors** (Claude Code provider): FRIDAY lets Claude Code load your connectors by dropping `--strict-mcp-config`, but pre-allows only FRIDAY's own tools. For every other tool, Claude Code must ask FRIDAY's `connector_permission` tool (`--permission-prompts host --permission-prompt-tool …`):
  - a read on an enabled connector → allowed and logged;
  - a write → your approval card;
  - any other connector, or a built-in tool like Bash → denied.

  With no claude.ai connector enabled, Claude Code stays fully locked down, exactly as before.

## Example

1. In Terminal: `claude mcp add jira --env JIRA_URL=… --env JIRA_API_TOKEN=… -- npx -y <your Jira MCP server>`, or connect Atlassian on claude.ai.
2. FRIDAY → Settings → Connectors → Refresh → turn **jira** on.
3. `/jarvis-mode fix PROJ-123`. FRIDAY reads the ticket on its own, does the work, and asks before it comments on or transitions the issue.

## Limitations

- **Servers that need a browser sign-in (OAuth)** can't be started by FRIDAY directly. Connect them on claude.ai and use them with the Claude Code provider.
- **claude.ai connectors with the API-key provider:** not available, because the sign-in belongs to Claude Code.
- **Results through Claude Code:** for claude.ai connectors, FRIDAY sees and logs each call and decides it, but the tool's result goes straight back to Claude Code, so FRIDAY's log records the decision, not the result.
- **Read or write is decided by name:** read/write classification uses the server's read-only hints when present, otherwise the tool's name. A tool with an unusual name that only reads will still ask, which is the safe default.
