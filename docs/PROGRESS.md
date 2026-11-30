# FRIDAY implementation checklist

Legend: ✅ implemented and covered by automated tests · 🟡 implemented, verified manually or partially · ⏳ pending / not done

## Phase 1–2 · Scaffold
- ✅ Electron 45 + React 19 + TypeScript (strict) + Vite (electron-vite) + Tailwind v4
- ✅ Secure window (context isolation, sandbox, no node integration, CSP, navigation lock, permission denial)
- ✅ Narrow preload bridge; per-channel zod validation; sender verification
- ✅ SQLite with migrations, WAL, FKs; corruption recovery
- ✅ Structured errors, redaction, activity + JSONL logging with retention
- ✅ Data directory initialization (`~/FRIDAY`, configurable, never overwrites)

## Phase 3 · Core chat
- ✅ AIProvider interface + AnthropicProvider (streaming, tools, structured output, model validation, model listing)
- ✅ Error mapping: missing/invalid credentials, 403, 404 model, 429, 5xx/529, context limit, timeout, abort, interrupted stream
- ✅ Bounded retries; single re-issue only for a stream interrupted before output
- ✅ Conversation persistence, titles, search (FTS5), delete, export (Markdown/JSON), continue
- ✅ Chat UI: streaming Markdown, code highlighting + copy, phases, stop, retry, timestamps, tool activity, plan progress, attachments, errors
- ✅ Settings screen (all settings functional) and secure credential storage (safeStorage/Keychain)
- ⏳ Live API verification in this environment (no key available) — run `npm run test:live`

## Phase 4 · Memory
- ✅ SOUL.md, AGENTS.md, USER.md, MEMORY.md defaults; daily notes; project KNOWLEDGE.md; knowledge/; memory-index.json
- ✅ Markdown-as-source-of-truth with SQLite FTS index, sync of manual edits
- ✅ Retrieval pipeline (preferences + ranked memory/knowledge hits within count and token budgets), usage tracking
- ✅ Conflict detection, explicit supersession, pending approvals, secret refusal, serialized atomic writes with backups
- ✅ Memory screen: browse/search/add/edit/delete, brain file editor, consolidation trigger, re-index, timestamps
- ✅ Backup/restore (full & memory), validation, safety backup, no secrets
- 🟡 Consolidation is an agent run (needs an API key; not exercised live)
- ⏳ Semantic/embedding search (interface ready)

## Phase 5 · Agent execution
- ✅ Tool registry with schemas, categories, risk, timeouts, assessment, logging behaviour
- ✅ Permission engine with mandatory boundaries and hybrid autonomy
- ✅ Approval workflow (persisted, UI cards with diff preview, cancellation expires approvals)
- ✅ Tasks: lazy creation, plans, progress, iterations, retries, errors, final factual execution report
- ✅ Iteration limit, task timeout, identical-call retry limit, global Stop and per-task cancel
- ✅ Interrupted tasks marked on restart (not auto-resumed, by design)

## Phase 6 · Developer tools
- ✅ File tools (list, read, search, info, write, edit, move, delete→trash, compare/diff) with path guard
- ✅ Terminal runner (argv, no shell, env allow-list, timeouts, process-group kill, bounded output)
- ✅ Command policy (prohibited/destructive/external/high/deps/execute)
- ✅ Git tools (status, diff, log, branches, create branch, commit*, push*) — *approval
- ✅ Project creation in workspace (refuses non-empty dirs), inspect, technology/command detection, indexing with .gitignore
- ✅ Toolchain detection with actionable hints; login-shell PATH adoption
- ✅ Build/test/fix loop verified end-to-end with a scripted model and real `npm test` runs
- 🟡 Debugging, code review, test-case generation: provided as skills + tools (model-driven; not exercised live)

## Phase 7 · Skills
- ✅ 10 built-in skills, discovery/search, auto-suggestion in context, load_skill
- ✅ User-created skills, review gating by permissions/extra files, content-hash re-review, run/failure tracking

## Phase 8 · Polish
- ✅ Dark theme design tokens, accent colors, font sizes, collapsible sidebar, light theme
- ✅ Empty/loading/error states, toasts, keyboard shortcuts (⌘N, ⌘., Enter/Shift+Enter)
- 🟡 Accessibility: labelled controls, roles, focus rings, reduced motion; no formal audit
- 🟡 Light theme functional but less tuned than dark

## Phase 9 · Validation
- ✅ `npm run typecheck` (node, web, test configs) — clean
- ✅ `npm run lint` — clean
- ✅ `npm test` — 131 tests passing
- ✅ `npm run test:e2e` — 4 Playwright tests against the real Electron app passing
- ✅ `npm run build` and `npm run dist:mac` (unsigned bundle launches and serves IPC)

## Phase 10 · Delivery
- ✅ README, ARCHITECTURE, SECURITY, DEVELOPMENT, TROUBLESHOOTING, backup & migration guide, sample config, setup script, implementation report
- ⏳ Code signing / notarization (not attempted)

## Phase 11 · Import from Claude
- ✅ claude.ai export importer (zip / folder / conversations.json; projects → knowledge)
- ✅ Claude Code importer (~/.claude transcripts, per-project memory notes, CLAUDE.md)
- ✅ Idempotent conversation import with original timestamps (schema v4: `source`, `external_id`)
- ✅ Distillation into *proposed* memories via API or Claude Code `--json-schema`; Keep/Discard review UI
- ✅ Tests: 16 new (parsers, idempotency, redaction, distill via both providers, cancel, rate limit, IPC picker enforcement, UI); verified read-only against a real ~/.claude
- ✅ Live sync: incremental Claude Code sync (mtime-tracked, grown chats refreshed, notes updated), watched folder for claude.ai export zips, optional auto-propose for idle chats; Live sync tab; verified against a real ~/.claude (14 sessions in 0.47 s, unchanged re-sync 1 ms)
- ⏳ Not tested against a real claude.ai export zip (format taken from the documented export layout; parser is defensive)

## Phase 12 · General audience
- ✅ SDK parity analyzer removed (screen, tool, IPC, built-in skill, tests; DB table dropped in migration v6). Unedited copies of the old skill are removed from existing chips; edited copies are kept as the user's own.
- ✅ New everyday skills: Correct Grammar, Draft an Email, Summarize a Document, Translate, Plan My Day, Research a Topic (replaces Research Technical Documentation)
- ✅ Retired developer-only skills: Analyze Codebase, Generate Test Cases, Review Code Changes, Analyze Error Logs, Generate Project Documentation (unedited copies removed from existing chips; edited copies kept)

## Phase 13 · Shortcuts
- ✅ Shortcut engine (12 step types, variables, inputs incl. git branches, per-shortcut folder, continue-on-error, cancel, run history, tasks + activity)
- ✅ Review-before-run trust model bound to the definition hash; policy limits still enforced; input values can't become option flags
- ✅ Shortcuts screen (tiles, editor with step library, review, inputs, live progress, result with Show in Finder), Dashboard pins, ⌘K, chat tools (list_shortcuts / run_shortcut with approval), AI drafting
- ✅ Tests: real git repo end-to-end (stash → switch → build → find → notify), failures/policy/cancel, clipboard + Ask FRIDAY, IPC, chat tools, UI flows

## Phase 14 · Challenges (365Days in FRIDAY)
- ✅ Shared challenge logic ported from the DayForge app (schedules, day states incl. partial, streaks, success rate, completion), DST-safe date keys
- ✅ ChallengeService (SQLite, check-in rules, +/- values, archive/duplicate, perfect-day event, reminders only when not checked in, ≤2 h late)
- ✅ Chat tools (create_challenge, check_in_challenge, list_challenges), AI planner from a goal, AI coach conversation, briefing item
- ✅ UI: Today (ring, week strip, one-tap check-ins), All, Insights (chart, leaderboard), details with calendar heatmap + day editor, editor, planner, Dashboard card
- ✅ Tests: logic, service, reminders, tools, planner/coach, briefing, UI flows

## Next steps (suggested)
1. Run `npm run test:live` with your key; then try the acceptance workflows in the app.
2. Per-task model selection (e.g. a cheaper model for consolidation and summaries).
3. Embedding-based retriever behind `MemoryService.retrieve`.
5. Code splitting for the renderer bundle (1.7 MB, mostly highlight.js languages).
6. Signing + notarization for distribution.

## Phase 15 · Automation & daily reports
- Shortcut triggers:
  - at a time, every N minutes, new file in a folder, new commits on a branch, app opens;
  - only for reviewed shortcuts, with input defaults;
  - capped at 10 runs an hour, never two at once, no loops from files a shortcut writes itself;
  - global pause.
- Daily standup and wrap-up from git, tasks, shortcut runs, Claude Code sessions and challenges, with "first thing tomorrow" carried into the next standup.
  - Claude-written when connected, a plain summary otherwise.
  - Scheduled, available in chat (`daily_report`).
- Tests: unit tests for triggers (fake clock, real folders and git) and daily reports (real repo with dated commits and an old stash), UI tests, and a real-app e2e where a dropped file runs a shortcut by itself.

## Phase 16 — Always allow

- Approval cards for elevated-risk commands offer **Always allow**. The rule (program + leading flags/sub-commands, or the exact command) is scoped to the folder and stored in kv `permissions:commandRules`.
- Never offered or applied to shells, inline code, destructive, publishing, sensitive-file or overwrite approvals, or arguments outside the authorized folders.
- `php -l`, `ruby -c`, `node --check` on plain files and interpreter `--version` are now classed as safe.
- Settings → Permissions lists the rules with Remove. Tests: `tests/commandRules.test.ts` (5) and an Always allow step in `tests/ui/app.test.tsx`.

## Phase 17 — Paste folder paths, chat opens at the bottom, drafts

- Every folder chooser opens one dialog (`components/FolderPicker.tsx`): paste a path (quotes, `~`, `file://`, `\ ` accepted) or Browse…. The main process checks that the folder exists, then a native "Use this folder?" dialog confirms it before it is authorized, so the renderer alone still can't grant access.
- Opening a conversation scrolls to the latest message and stays pinned while it renders, until you scroll up.
- Unsent chat text is saved per conversation (`lib/drafts.ts`, local storage) and restored when you come back, even after a restart. Sending clears it.
- Tests: `tests/folderPaste.test.ts`, `tests/ui/folderDraft.test.tsx`; checked in the real app with a 40-message conversation.

## Phase 18 — Engineering Mode

- Skills: `friday-principles` (auto-loaded) plus `friday-mode`, `-architect`, `-investigate`, `-swarm`, `-review`, `-verify`, `-refactor`, `-security`, `-blast-radius`, `-why`, `-reflect`, `-parity`, each with purpose, inputs, workflow, output and verification. A leading `/skill-id` in any message attaches the skill (`parseSkillCommands`).
- Sessions (migration v10 `engineering_sessions`, `engineering_tasks`; `EngineeringService`):
  - workflow, 12-stage pipeline (`engineering_stage` tool), agents, findings;
  - interrupted detection, resume brief;
  - originals saved before the first change of each file, and rollback;
  - verification derived from recorded commands;
  - an engineering section in the execution report.
- Agents: `delegate_agents` with role tool allow-lists, developer file ownership, `planBatch` (parallel only when safe), findings parsing.
  - Runs on the Claude API, or one Claude Code process per agent with its own MCP bridge.
- Tools: `platform_inventory`, `save_skill` (approval with content/diff preview; elevated skills disabled until reviewed).
- UI: Engineering screen (sidebar and palette), live `engineering_updated` events.
- Tests: `tests/engineering.test.ts` (18), `tests/ui/engineering.test.tsx` (4), an Engineering agents test in `tests/claudeCode.test.ts`, and updated skills counts.
- Real app: a `/friday-review` ran on real Claude Code (recorded workflow and stage; reported "not verified" instead of inventing results).

## Phase 19 — Knowledge graph and memory intelligence

- Migration v11:
  - `kg_entities` (+ `kg_fts`), `kg_edges` and `kg_versions`;
  - `GraphStore` interface with a `SqliteGraphStore` implementation.
- `GraphIndexer` (deterministic, no tokens), which indexes:
  - projects, files, symbols and imports;
  - git commits, plus bugs inferred from "fix:" commits;
  - tasks and their file changes;
  - conversations, skills, decisions from memory, and Engineering findings.
  - Secret files are skipped and only authorized folders are indexed.
- `KnowledgeService`:
  - records with dedup (decisions never merged), and model extraction (off by default);
  - user edit, delete and restore with versions; promote to MEMORY.md;
  - consolidation: duplicates, conflicts, outdated, undocumented, linking, project history, retention;
  - briefing insights.
- `KnowledgeRetriever`:
  - keyword, fuzzy and graph traversal; intents; time, project and source filters; optional AI query expansion;
  - a `SemanticIndex` hook (no embeddings backend);
  - citations.
- Tools: `knowledge_query` (also available to agents) and `knowledge_record`.
  - Engineering Mode and `delegate_agents` get project-scoped knowledge.
- UI:
  - Knowledge screen with Search, Graph (lazy force layout), Timeline, Records and Review;
  - an entity panel with sources, relationships, confidence, history, edit, delete, restore, save to memory and extract;
  - settings.
- Tests: `tests/knowledge.test.ts` (14, including a benchmark) and `tests/ui/knowledge.test.tsx` (4). Checked in the real app with a real git repository.

## Phase 20 — Connectors (MCP)

- `ConnectorService`:
  - discovers servers from `~/.claude.json` (user and per-folder), project `.mcp.json` files and `claude mcp list` (claude.ai connectors);
  - connects local stdio/HTTP/SSE servers as an MCP client and registers their tools (`mcp_<server>__<tool>`) under the new `connector` permission category: reads allowed, writes mandatory approval, deletes marked destructive.
- Claude Code: when a claude.ai connector is enabled, the strict MCP config is dropped and permission prompts go to FRIDAY's `connector_permission` bridge tool (allow reads, approve writes, deny everything else; each call logged).
- Engineering agents get read-only connector tools. Settings → Connectors UI.
- Tests:
  - `tests/connectors.test.ts` (7), using a real stdio MCP server stand-in;
  - a Claude Code end-to-end test of the permission flow;
  - `tests/ui/connectors.test.tsx`.

## Phase 21 — Workday Intelligence (Slack + Google Meet)

- Migration v12: `work_messages` (text encrypted), `work_meetings` (transcript encrypted), `work_tasks` (+ FTS) and `work_items`.
- Connectors:
  - Slack: user token from your own app (manifest provided), read-only scopes, incremental and paginated sync, permalinks;
  - Google: Desktop OAuth with PKCE and a loopback redirect, Calendar and Meet transcripts.
- Extraction with the selected model. Checks in code: verbatim evidence, the task must be yours, commitments must quote you, explicit versus inferred.
- Tasks: deduplication across sources, conflicting-deadline and reassignment flags, a confirm/dismiss lifecycle, never completed automatically.
- Briefing and end-of-day report (labelled AI summary on request), search with intents and sources, grouped notifications with quiet hours, data controls, audit log.
- Workday screen: Briefing, My tasks, Meetings, Slack, Pending responses, Timeline, Ask and Connections. Dashboard briefing items.
- Tests: `tests/workday.test.ts` (11) and `tests/ui/workday.test.tsx` (4), with stand-in Slack, Google and model.

## Phase 22 — Voice mode & custom voices

- First-class voice control: a speaker toggle in the chat header (on/off, pulses and stops while speaking), driven by the existing speaking state.
- Voice provider setting `system` | `custom`:
  - system = macOS `say` voices (offline), with guidance to add premium/Personal voices;
  - custom = user-configured TTS service (OpenAI-compatible or ElevenLabs), for a specific/cloned voice. Opt-in, warns text is sent out.
- `customTts.ts`: builds the request, synthesises audio in the main process; the renderer plays the returned clip (`speak_audio` event). Key stored encrypted (`tts_api_key`), never exposed; `voice:setKey`/`voice:status` IPC; `voice:stop` stops both system and custom audio.
- Tests: `tests/voice.test.ts` (6) and a custom-voice settings case in `tests/ui/hud.test.tsx`. Also hardened the fake bridge's `settings:update` to deep-merge.
