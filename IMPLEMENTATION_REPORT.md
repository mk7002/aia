# FRIDAY v0.1.0 — implementation and test report

Date: 2026-11-01 · Environment: macOS 26.0 (arm64), Node 20.20.2 (tooling), Electron 45.2.1 / Node 24.22 (app and tests), npm 10.8.2. Flutter, Xcode and CocoaPods are installed; global Gradle is not. No `ANTHROPIC_API_KEY` was available.

## Summary

FRIDAY is a working Electron desktop application (~12.5k lines of TypeScript, ~2.4k lines of tests). It launches without configuration, initializes `~/FRIDAY`, persists memory in Markdown with an SQLite FTS index, and runs a bounded Claude tool-use loop. Every tool call goes through schema validation, a permission engine, optional user approval and audit logging.

**One thing is unverified:** real calls to the Claude API. The provider is exercised through the real `@anthropic-ai/sdk` against a mocked HTTP layer (streaming SSE, tool use, thinking blocks, every error class). An opt-in live suite (`npm run test:live`) is ready for your key.

## Validation results (actually executed)

| Check | Command | Result |
|---|---|---|
| Type-check (main, renderer, tests) | `npm run typecheck` | ✅ no errors |
| Lint | `npm run lint` | ✅ no errors or warnings |
| Unit, integration and UI tests | `npm test` | ✅ **131 passed** in 11 files |
| End-to-end (real Electron app) | `npm run test:e2e` | ✅ **4 passed** |
| Production build | `npm run build` | ✅ |
| macOS bundle | `npm run dist:mac` | ✅ `release/mac-arm64/FRIDAY.app` built **unsigned**; launch smoke test passed (IPC from asar, native SQLite, skills installed) |
| Live Claude API | `npm run test:live` | ⏳ **skipped — no API key in this environment** |
| Dependency audit | `npm audit` | 19 moderate advisories, all in dev/build tooling (minimatch via electron-builder/glob chain); none in runtime dependencies |

## Acceptance workflows

| Workflow | Status | Evidence |
|---|---|---|
| A — Start FRIDAY | ✅ | e2e: launch, first-run init, navigation through all screens |
| B — Chat with Claude | ✅ (mocked) / ⏳ live | `tests/agent.test.ts` streaming chat; `tests/provider.test.ts`; live suite pending your key |
| C — Remember across restart | ✅ | agent test (memory retrieved after an app restart on the same data dir); e2e (UI-saved memory persists across app relaunch and appears in `MEMORY.md`) |
| D — Search knowledge selectively | ✅ | agent test asserts the request contains the relevant memory and fewer than 10 of 30 unrelated memories; history bounded |
| E — Create a project | ✅ | agent test: plan → `create_project` → files written in workspace; refuses a non-empty directory |
| F — Run tests | ✅ | agent test runs real `npm test` and captures exit codes 1 and 0 |
| G — Diagnose a failure | ✅ (scripted model) | model receives the real failing output, applies `edit_file`, re-runs, passes; report lists both runs |
| H — Protect existing work | ✅ | tool tests: overwrite refused or needs approval with diff; delete needs approval and goes to trash; create_project refuses existing projects |
| I — Review activity | ✅ | activity log entries for commands/files/task asserted; Tasks screen shows tool I/O, file changes, approvals, report |
| J — Cancel work | ✅ | stopping kills a running `sleep 30` within seconds; no further model calls; approval-wait cancellation expires the approval |
| K — Back up and restore elsewhere | ✅ | full backup restored into a second installation with no key; archive scanned for the secret; tamper, traversal and newer-schema archives rejected |
| L — SDK parity analysis | ✅ | parity test on Kotlin and Swift fixtures: equivalent, partially equivalent, behaviour differs (default 30 vs 60), missing on Android, manual verification (name only in tests/internal code), with file:line evidence and MD/JSON/CSV exports |
| M — No configured services | ✅ | e2e and agent tests: launches without a key; chat explains the missing key; memory, dashboard and parity work |

## What was built

- **Electron shell:** context isolation, sandbox, CSP, navigation lock, sender checks, single-instance lock, login-shell PATH adoption, data-dir resolution (env → bootstrap → `~/FRIDAY`).
- **IPC:** 62 typed channels, a strict zod schema per channel, `Result<T>` with structured, redacted errors. Paths that grant access must come from native dialogs.
- **Provider:** `AIProvider` interface and `AnthropicProvider`, covering:
  - adaptive thinking and effort, gated by model capability;
  - eager input streaming, with re-validation of tool inputs;
  - server-side refusal fallback;
  - optional Anthropic web search/fetch;
  - model validation and listing;
  - full error mapping.
- **Agent engine:** a bounded loop with context retrieval, plans, lazy task creation, approvals, an identical-call retry limit, iteration and timeout limits, cancellation, `max_tokens`/refusal/`pause_turn` handling, and an execution report built from recorded data.
- **Tools (31):** files, terminal, Git, projects, toolchains, memory, planning, skills and SDK parity.
- **Security:**
  - path guard with symlink resolution;
  - forbidden credential directories;
  - protection of FRIDAY's internal data;
  - sensitive-file approvals;
  - shell-free command policy;
  - permission engine with mandatory boundaries;
  - env allow-list for child processes;
  - redaction everywhere.
- **Memory:** Markdown brain, FTS5 index, retrieval with budgets, conflict detection and supersession, approvals, backups of every edit, consolidation via the agent.
- **Projects:** detection for Flutter, Dart, Android, Gradle, Kotlin, iOS, Xcode, CocoaPods, SPM, Node, TypeScript and others; `.gitignore`-aware indexing; project knowledge files; project-scoped context.
- **Skills:** 10 built-ins, user skills, review gating with content hashes, run tracking.
- **Backup:** tar.gz archives with a SHA-256 manifest and an SQLite online backup; validated restore with an automatic safety backup.
- **UI:** Dashboard, Chat, Projects, Tasks, Memory (entries, files, backup), Skills, SDK Parity, Activity, Settings (AI, Memory, Workspace, Permissions, Appearance, Application). Dark design system with accent colors, a light theme and font sizes.

## Known limitations

1. **Live API not exercised here.** Run `ANTHROPIC_API_KEY=… npm run test:live` (three small requests on low effort).
2. **Not signed or notarized.** Gatekeeper will warn; see TROUBLESHOOTING.
3. **SDK parity analysis is regex-based.** It reads declarations and does not type-check. Behavioural equivalence is never claimed; "equivalent" means matching signatures only, and uncertain matches are marked for manual verification.
4. **Memory search is keyword-based** (FTS5/BM25). Semantic search is not implemented, though the retriever is isolated.
5. **Web research is gated only by its Settings switch.** Anthropic runs those tools server-side, so individual searches don't go through approval. It is off by default.
6. **Interrupted tasks are not auto-resumed.** They are marked `interrupted`, and the user decides whether to retry.
7. **Debugging, code review, test-case generation and consolidation are model-driven.** They run through skills and tools, and their quality depends on Claude. Only the scripted build/fix loop was verified.
8. **Commands run without a shell,** so pipelines and redirects are unsupported by design.
9. **Per-task model selection is not implemented** (it was optional).
10. **The renderer bundle is 1.7 MB,** mostly highlight.js languages. This is acceptable for a desktop app, but code-splitting is possible.
11. **First key save may trigger a macOS Keychain prompt,** because the app is unsigned.
12. **`npm install` needs `legacy-peer-deps`** (set in `.npmrc`) because of an npm 10.8 resolver crash.

## Update — Claude subscription support (Claude Code provider)

Added a second provider that uses a Claude Pro/Max subscription through the locally installed Claude Code CLI (`claude -p`, stream-json). Claude Code runs the loop with its built-in tools disabled; FRIDAY's tools are served over a private per-run MCP bridge, so permissions, approvals and the audit log are unchanged. Tested with a fake `claude` executable that speaks the stream-json protocol and calls the bridge with the official MCP client (12 tests: status/login detection, connection test, streaming, CLI lockdown flags, API key not passed, tool execution with approval denial, cancellation, error mapping, missing binary, bridge authentication), plus a UI test for the provider switch. **Not run against the real Claude Code CLI here** — it is not installed on this Mac; run `FRIDAY_LIVE_CLAUDE_CODE=1 npm run test:live` after installing and signing in. Current totals: `npm test` 144 passed, `npm run test:e2e` 4 passed.

## Decisions worth knowing

- Tests run on Electron's Node to share the better-sqlite3 ABI with the app. This was also required because vitest 5 needs Node ≥ 22.
- VS Code's integrated terminal exports `ELECTRON_RUN_AS_NODE=1`, which breaks Electron app launches; the npm launch scripts unset it.
- I removed a planned `utilityModel` setting because nothing used it; the spec forbids settings that look functional but aren't.
- Project knowledge is not duplicated into its own table. It lives in Markdown and is indexed, which avoids redundant storage.

## Bugs found and fixed during validation

- The engine's stream re-issue also fired for HTTP 500s, doubling the SDK's retries. It is now restricted to tagged `stream_interrupted` errors.
- `git --version` was misclassified as high-risk, because the global-option skipping consumed `--version`.
- Relative-path rendering broke on macOS's `/var` → `/private/var` symlink.
- Send failures showed both a toast and a banner whose Retry would re-send an older message. Now only a toast appears and the draft is kept.

## Next steps

See [docs/PROGRESS.md](docs/PROGRESS.md#next-steps-suggested).
