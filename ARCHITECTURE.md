# FRIDAY architecture

## Process model

```
┌────────────────────────── Renderer (sandboxed, no Node) ──────────────────────────┐
│ React 19 + Zustand + Tailwind v4                                                    │
│ screens/  Chat · Dashboard · Projects · Tasks · Memory · Skills · Parity · Activity │
│ lib/api.ts → window.friday.invoke(channel, req)     window.friday.onEvent(listener) │
└───────────────────────────────┬────────────────────────────────▲───────────────────┘
                                │ contextBridge (preload)        │ AgentEvent stream
                                ▼ only IPC_CHANNELS              │
┌─────────────────────────────── Main process ───────────────────┴───────────────────┐
│ index.ts      window, CSP, navigation lock, sender check, ipcMain.handle per channel│
│ ipc/          zod schema per channel → dispatch → handler → Result<T>               │
│ services/app  FridayApp composition root (no Electron imports → testable headless)  │
│   ├─ agent/       AgentEngine · ContextBuilder · ApprovalService                    │
│   ├─ providers/   AIProvider interface · AnthropicProvider (@anthropic-ai/sdk)      │
│   ├─ tools/       ToolRegistry · file/dev/agent tools · processRunner               │
│   ├─ security/    PathGuard · commandPolicy · permission engine                     │
│   ├─ brain/       BrainStore (Markdown) · MemoryService (index + retrieval)         │
│   ├─ projects/    ProjectService · detection · file walker · toolchains             │
│   ├─ skills/      SkillService · built-in skills                                    │
│   ├─ parity/      symbol extraction · ParityService                                 │
│   ├─ backup/      BackupService (tar.gz + manifest + SQLite backup API)             │
│   ├─ credentials/ SafeStorageCredentialStore (Keychain-backed)                      │
│   ├─ db/          better-sqlite3 · migrations · repositories                        │
│   └─ core/        errors · redaction · logger · settings · paths · diff · util      │
└────────────────────────────────────────────────────────────────────────────────────┘
```

`src/shared/` holds plain types and the IPC contract (`IpcContract`), imported by both sides. A compile-time check guarantees every contract channel is exposed.

## Request lifecycle (one chat message)

1. `chat:send` → `AgentEngine.send` stores the user message and starts a **run** (one per conversation at a time).
2. **Retrieve** — `ContextBuilder.build` creates:
   - a stable **system prompt**: SOUL.md + AGENTS.md + USER.md + runtime facts (workspace, authorized roots, autonomy, web research on/off) — cache-friendly (`cache_control` on the system block);
   - a per-request `<friday_context>` block prepended to the user turn: local time, active project summary, stable preferences, top FTS hits from memories and the knowledge index (bounded by count and token budget, with `mem:ID` references), matching skills.
3. **History** — the last N messages of the conversation as text (bounded by a token budget). Prior turns are summarised as text (+ "tools used" line); tool payloads from earlier turns are not resent.
4. **Loop** (bounded by `maxIterations` and `taskTimeoutMs`):
   - `provider.streamResponse` with all tool specs; text deltas stream to the UI; thinking/tool-input/server-tool starts update the phase.
   - The assistant content (including thinking blocks as opaque parts) is appended unchanged within the run.
   - `pause_turn` → continue; `refusal` → stop with a note; `max_tokens` with a tool call → do **not** run it, return an error result.
   - Each tool call goes through `ToolRegistry.execute` (see below). Results are returned in a single user turn.
   - An identical call that failed `maxToolRetries` times is refused without execution.
5. **Finish** — the assistant message (text, tool activity, sources, memory refs, token usage) is saved; the task (if any) gets its final status and an **execution report generated from recorded tool executions and file changes**, not from model claims; a daily-note line is appended when automatic memory is on; used memories get usage metadata.

A run becomes a **task** lazily — the first state-changing tool call (or `plan_task`) creates it. Plain chat creates no task.

## Tool execution pipeline

```
model tool_use ─▶ registry lookup ─▶ zod input validation ─▶ tool.assess(input)
     (unknown → error)     (invalid → error, not executed)     │  PathGuard / commandPolicy / overwrite check
                                                               ▼
                                     permission engine decide(category, risk, flags, settings)
                                       deny ─▶ "denied by policy" result
                                       ask  ─▶ ApprovalService (persisted, UI card, abortable)
                                       allow
                                                               ▼
                         execute with timeout + AbortSignal (task cancel ∪ timeout)
                                                               ▼
              output schema check · redaction · <untrusted_content> wrapping · truncation
                                                               ▼
                         tool_executions row + activity log + UI events
```

Each tool declares: name, description, zod input and output schemas, permission category, base risk, timeout, `summarize`, optional `assess`, `execute`, and `logInput` (e.g. file contents are not logged, only their size).

## Persistence

**SQLite** (`database/friday.sqlite`, WAL, foreign keys, append-only migrations in `db/migrations.ts`):

| Table | Purpose |
|---|---|
| `conversations`, `messages` (+ `messages_fts`) | chat history, tool activity/sources/usage in `meta` JSON |
| `tasks`, `task_steps` | task state, plan, progress, retries, error, final report |
| `tool_executions`, `file_changes`, `approvals` | audit of every tool call, file change and approval |
| `memories` (+ `memories_fts`), `memory_sources` | index of Markdown memory entries + timestamps, usage, supersession, provenance |
| `knowledge_chunks` (+ `knowledge_fts`) | heading-chunked index of daily notes, project knowledge, knowledge files, skills, USER.md |
| `projects`, `project_files` | registered projects and file metadata (no file contents) |
| `skills`, `skill_runs` | enablement, review hashes, run/failure counts |
| `activity_logs` | redacted audit log (retention-pruned) |
| `parity_reports`, `kv`, `schema_migrations` | parity results, small app state, migration history |

Decision: project knowledge is *not* duplicated into a separate `project_knowledge` table — it lives in `brain/projects/<slug>/KNOWLEDGE.md` and is indexed in `memories` (bullet entries) and `knowledge_chunks` (sections).

**Markdown brain** is the source of truth for memory. `MemoryService.sync()` reconciles: bullets without `<!-- mem:ID -->` get IDs, edited bullets update the index, removed bullets are deleted from it. All writes are serialized, atomic (temp file + fsync + rename) and preceded by a timestamped backup in `brain/backups/`.

**Startup recovery**: a corrupt database is moved aside (`*.corrupt-<ts>`) and recreated, then the memory index is rebuilt from Markdown; unreadable core Markdown files are preserved and replaced with defaults; invalid JSON config is preserved and replaced with defaults; tasks left running are marked `interrupted` and pending approvals `expired`.

## Memory chips

A chip is a data folder with `chip.json` (id, name, description). `ChipService` (`src/main/chips/`) owns the loaded `FridayApp` and the `ChipLibrary` (list + active chip, in Electron userData). Loading a chip closes the current `FridayApp` (stopping nothing silently — loading is refused while runs are active) and creates a new one for the target folder; on failure the previous chip is reopened. IPC handlers receive a `Proxy` that always forwards to the currently loaded app, so no handler holds a stale reference; the window title and renderer reload after a swap. New chips are initialised by `BrainStore.initialize(name)` with templates personalised for the name, and inherit the AI provider settings. The context builder tells the model which chip it is. Backups include `chip.json`, and `importArchive` materialises an archive as a new chip.

## Claude Code (subscription) path

When `settings.ai.provider` is `claude-code`, Claude Code runs the agent loop instead of FRIDAY's own loop:

```
AgentEngine.runViaClaudeCode
  ├─ startToolBridge()  →  MCP server (official SDK, Streamable HTTP) on 127.0.0.1:<random>, bearer token, exact Host check
  │                         tools/list = ToolRegistry specs · tools/call → executeTool() (same retry limit, permissions,
  │                         approvals, activity tracking as the API path)
  └─ runClaudeCode()    →  claude -p --output-format stream-json --verbose --include-partial-messages
                             --system-prompt-file <FRIDAY prompt> --tools "" (built-ins off; WebSearch,WebFetch if web research)
                             --mcp-config <bridge> --strict-mcp-config --allowedTools mcp__friday__*
                             --permission-prompts none --setting-sources user --disable-slash-commands
                             --no-session-persistence --max-turns <maxIterations> [--model] [--effort]
                           cwd: <data>/runtime/claude-code (empty, so no project hooks/.mcp.json/CLAUDE.md)
                           env: FRIDAY allow-list (no ANTHROPIC_API_KEY → subscription login), MCP idle/tool
                           timeouts raised to the task timeout so approvals can wait, background tasks off
```

The prompt is one message: a bounded transcript of earlier turns, the `<friday_context>` block and the current request. Stream events become the same `AgentEvent`s as the API path; failures (not signed in, usage limit, old CLI, model unavailable) map to `FridayError`s. Cancellation sends SIGINT → SIGTERM → SIGKILL to the CLI's process group and aborts in-flight bridge calls.

## Provider abstraction

`AIProvider` (`providers/types.ts`): `generateResponse`, `streamResponse`, `generateStructuredOutput`, `getProviderCapabilities`, `validateConfiguration`, `listModels`, using provider-neutral `ChatTurn`/`ContentPart` types. Provider-specific blocks that must round-trip (thinking, server tool results) travel as `opaque` parts.

`AnthropicProvider` uses `client.beta.messages.stream()` + `finalMessage()`; sets adaptive thinking and effort only on models that support them; `eager_input_streaming` on client tools (inputs are re-validated by zod before execution); server-side refusal fallback (`fallbacks: "default"`) on supported models; web search/fetch server tools when enabled. SDK errors are mapped most-specific-first to `FridayError` categories (credentials, config/404, rate_limit, provider, timeout, network, cancelled). Retries are the SDK's bounded `maxRetries`; the engine adds at most one re-issue for a stream interrupted before any visible output.

## Key decisions

| Decision | Rationale |
|---|---|
| Own tool loop instead of the SDK tool runner | Needs per-call approvals that block on the user, persistence of every step, cancellation that kills process groups, retry policy, and task tracking. |
| Markdown as memory source of truth | Human-readable, editable, portable, diff-able; SQLite is a rebuildable index. |
| FTS5 retrieval behind `MemoryService.retrieve` | No paid vector DB; deterministic; replaceable by embeddings later. |
| No shell for commands | Structured argv eliminates injection via pipes/`;`/`$()` and makes policy classification reliable. |
| Tests run on Electron's Node (`ELECTRON_RUN_AS_NODE=1`) | One native ABI for better-sqlite3 in tests and app; system Node 20 is too old for vitest 5. |
| safeStorage instead of keytar | keytar is unmaintained; safeStorage is built into Electron and Keychain-backed on macOS. |
| Credentials file outside the data dir | Backups/migrations of `~/FRIDAY` can never contain keys. |
| One run per conversation | Prevents interleaved tool loops editing the same files; different conversations may run concurrently. |
