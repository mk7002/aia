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
- ✅ SDK parity analyzer with evidence, alias search, statuses, Markdown/JSON/CSV export, UI screen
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

## Next steps (suggested)
1. Run `npm run test:live` with your key; then try the acceptance workflows in the app.
2. Per-task model selection (e.g. a cheaper model for consolidation and summaries).
3. Embedding-based retriever behind `MemoryService.retrieve`.
4. AST-based parity extraction (kotlinc/SourceKit) for higher-confidence comparisons.
5. Code splitting for the renderer bundle (1.7 MB, mostly highlight.js languages).
6. Signing + notarization for distribution.
