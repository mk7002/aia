# FRIDAY — personal AI desktop assistant

FRIDAY is a macOS desktop assistant (Electron + React + TypeScript) that uses Claude as its reasoning engine, keeps its own persistent memory in readable Markdown, and does real software-engineering work through a controlled, auditable tool layer: file operations, a terminal runner, Git, project creation, build/test loops, debugging, and everyday writing help (grammar, emails).

Every action FRIDAY takes is validated against a schema, checked by a permission engine, logged, and — when it is risky — paused for your approval.

> Status: v0.1.0, built and tested locally. The live Claude integration is implemented and covered by mocked tests plus an opt-in live test suite; it has **not** been run against the real API in the build environment (no API key was available). See [IMPLEMENTATION_REPORT.md](IMPLEMENTATION_REPORT.md).

## Contents

- [Quick start](#quick-start)
- [Configure Claude](#configure-claude)
- [What FRIDAY can do](#what-friday-can-do)
- [The FRIDAY data directory](#the-friday-data-directory)
- [Commands](#commands)
- Further docs: [ARCHITECTURE.md](ARCHITECTURE.md) · [SECURITY.md](SECURITY.md) · [DEVELOPMENT.md](DEVELOPMENT.md) · [TROUBLESHOOTING.md](TROUBLESHOOTING.md) · [docs/BACKUP_AND_MIGRATION.md](docs/BACKUP_AND_MIGRATION.md) · [docs/PROGRESS.md](docs/PROGRESS.md)

## Quick start

Requirements: macOS (Apple Silicon or Intel), Node.js ≥ 20.19, npm ≥ 10, Xcode Command Line Tools (for native module builds if no prebuilt binary is available).

```bash
cd friday
./scripts/setup.sh          # checks prerequisites, installs dependencies, type-checks
npm run dev                 # launch FRIDAY in development mode (hot reload)
```

Or step by step:

```bash
npm install                 # .npmrc sets legacy-peer-deps (works around an npm 10 resolver bug)
npm run build               # type-check + production bundles in out/
npm start                   # run the production build
```

Build a local, unsigned app bundle:

```bash
npm run dist:mac            # → release/mac-arm64/FRIDAY.app (NOT signed or notarized)
```

The first launch creates `~/FRIDAY/` with default instructions, memory files, the SQLite database and an empty workspace. Existing files there are never overwritten.

## Configure Claude

FRIDAY can use Claude in two ways. Choose in **Settings → AI → How FRIDAY connects to Claude**.

### Option A — your Claude Pro/Max subscription (via Claude Code)

No API key needed. FRIDAY drives the Claude Code CLI installed on your Mac, which uses your subscription login.

1. Install Claude Code (see <https://claude.com/claude-code>), open Terminal, run `claude`, and sign in with your Claude account. Version 2.1.259 or later is required.
2. In FRIDAY: **Settings → AI → Claude subscription (via Claude Code)**, then **Check again** and **Test connection**.
3. Optionally pick a model alias (Sonnet/Opus/Haiku or account default) and effort level. Lower effort uses less of your plan.

How it works: FRIDAY runs `claude -p` with **all of Claude Code's own tools disabled**. FRIDAY's tools are exposed to it through a private MCP server on `127.0.0.1` protected by a one-time token, so every action still goes through FRIDAY's permission engine, approvals and activity log. `ANTHROPIC_API_KEY` is never passed to Claude Code. Usage counts toward your plan's limits (shared with claude.ai); long agent tasks can reach them.

### Option B — an Anthropic API key

A Claude.ai subscription does not include API access — create a key at <https://console.anthropic.com> (pay-as-you-go).

1. Open **Settings → AI**, choose **Anthropic API key**, paste the key, **Save**. It is encrypted with Electron `safeStorage` (key held in the macOS Keychain) and stored outside `~/FRIDAY`, so it is never part of a backup. macOS may ask once to allow FRIDAY to use its Keychain item.
2. Click **Test connection**. FRIDAY retrieves the configured model from the API and reports the real result.
3. Optionally pick a different model (**Load available models**), effort level, output limit, timeout and retry limit.

Alternatively, launch with `ANTHROPIC_API_KEY` in the environment; a stored key takes precedence.

Defaults: model `claude-opus-5-5`, adaptive thinking, effort `high`, streaming, 2 bounded retries, server-side refusal fallback enabled (Anthropic beta, supported models only), web research **off**.

Without a key (or without Claude Code) FRIDAY still launches; memory, projects, skills, tasks, activity and backups work. Chat explains what is missing.

## What FRIDAY can do

| Area | What you get |
|---|---|
| **Chat** | Streaming Markdown responses, syntax-highlighted code with copy buttons, live phases (searching memory → calling Claude → running tool → waiting for approval), tool activity, plan progress, stop, retry, attachments (text files), export. |
| **Agent engine** | Tool-use loop with typed tools, plans (`plan_task`/`update_plan`), iteration limit, task timeout, identical-call retry limit, cancellation that kills child process groups, and a factual execution report built from recorded tool runs. |
| **Memory** | `MEMORY.md` long-term memory, daily notes, per-project `KNOWLEDGE.md`, knowledge files, conversation history — indexed with SQLite FTS5 and retrieved selectively per request (never the whole database). Conflict detection, explicit supersession, approval for permanent preferences, backups of every edit. |
| **Projects** | Add existing repositories (detects Flutter/Dart, Android/Gradle/Kotlin, iOS/Xcode/CocoaPods/SPM, Node/TypeScript, …), refresh the index (respects `.gitignore`), project-scoped chat context, or let FRIDAY create new projects in the workspace — never overwriting a non-empty directory. |
| **Tools** | list/read/search/info/write/edit/move/delete/compare files; `run_command` (argv only, no shell); git status/diff/log/branches/create branch/commit/push; create/inspect project; detect toolchains; memory search/save, project notes, daily notes, conversation search; core-instruction change proposals; skills. Optional Anthropic web search/fetch. |
| **Skills** | 9 everyday built-in workflows plus the Engineering Mode skills — everyday: Correct Grammar, Draft an Email, Summarize a Document, Translate, Plan My Day, Research a Topic, Summarize Daily Work; for coding: Create New Project, Debug Build Failure — plus your own. Elevated user skills stay disabled until reviewed. |
| **Challenges** | 365Days-style habit challenges: yes/no or numeric targets, durations, schedules, reminders, one-tap check-ins, streaks, calendar heatmap, insights and leaderboard. Claude can plan challenges from a goal, create them and log check-ins from chat, and coach you on your progress. See [docs/CHALLENGES.md](docs/CHALLENGES.md). |
| **Shortcuts** | One-click Run buttons that chain steps: Ask FRIDAY (with skills), clipboard, notifications, open apps/sites, speak, notes, find files, Git and commands. Templates (fix grammar in clipboard, plan my day, build app from branch, code review a branch…), Claude steps that do real work with tools, triggers that run shortcuts automatically (time, interval, new file, new commits, app opens), describe-it-to-FRIDAY drafting, inputs (incl. a git-branch picker), live progress, review-before-run safety, pin to Dashboard, ⌘K and chat. See [docs/SHORTCUTS.md](docs/SHORTCUTS.md). |
| **Workday** | Slack + Google Calendar/Meet (read-only, your own OAuth apps): tasks assigned to you, requests waiting for your reply, your promises, decisions and blockers, each with verbatim evidence and links; one deduplicated task list you confirm; morning briefing and end-of-day report; "Ask" with sources; grouped notifications with quiet hours; encrypted at rest. See [docs/WORKDAY.md](docs/WORKDAY.md). |
| **Connectors** | Reuse the MCP servers you set up for Claude Code (Jira, Linear, GitHub…) and your claude.ai connectors: reads run and are logged, every change asks first, tokens are never shown or stored. See [docs/CONNECTORS.md](docs/CONNECTORS.md). |
| **Knowledge** | A knowledge graph of projects, files, functions/classes, imports, git commits, tasks, conversations, skills, decisions and lessons, with sources, confidence and provenance on every record. Natural-language questions ("which files changed for inbox support?", "have we seen this error?"), graph explorer, timeline, review queue (duplicates, conflicts, outdated, undocumented), version history and corrections. Feeds Engineering Mode and the briefing. See [docs/KNOWLEDGE.md](docs/KNOWLEDGE.md). |
| **Engineering Mode** | `/friday-mode` and 10 specialist commands (`/friday-architect`, `-investigate`, `-swarm`, `-review`, `-verify`, `-refactor`, `-security`, `-blast-radius`, `-why`, `-reflect`): workflow selection, a 12-stage pipeline with checkpoints and resume, Architect/Developer/Reviewer/Tester/Security agents (parallel only when safe, developers limited to their own files), verification from real exit codes, rollback of changed files, platform parity analysis, and an Engineering screen. See [docs/ENGINEERING.md](docs/ENGINEERING.md). |
| **Daily** | Morning standup (Yesterday / Today / Blockers) and evening wrap-up (done, still open incl. unpushed work and forgotten stashes, first thing tomorrow) written from real git commits, tasks, shortcut runs, Claude Code sessions and challenges; scheduled, copyable, in chat. See [docs/DAILY.md](docs/DAILY.md). |
| **Memory chips** | Multiple portable minds (FRIDAY, JARVIS, …): each chip is one folder with its own personality, memory, skills, conversations and settings. Create from the default knowledge, hot-swap, fork, import from backups. See [docs/MEMORY_CHIPS.md](docs/MEMORY_CHIPS.md). |
| **Import from Claude** | Bring in your claude.ai / Claude app export (.zip) and Claude Code history (`~/.claude`): chats become searchable history, Projects and memory notes become knowledge, optional distillation proposes long-term memories you approve one by one, and **Live sync** keeps Claude Code history current automatically and auto-imports new claude.ai exports from your Downloads. See [docs/IMPORT.md](docs/IMPORT.md). |
| **JARVIS layer** | Animated arc-reactor core showing live state, chip boot sequence, ⌘K command palette, ⌥Space Quick Ask HUD over any app, spoken replies (macOS voices), local briefings and real system vitals, routines & reminders with notifications. A live Claude widget shows how many Claude instances are working (FRIDAY's own and Claude Code sessions on your Mac) and how much of your plan's session and weekly limits is left. See [docs/EXPERIENCE.md](docs/EXPERIENCE.md). |
| **Control** | Dashboard, task list with plans/tool output/file changes/approvals/final reports, searchable activity log with retention and export, global Stop (⌘.). |
| **Always allow** | An approval card for an unrecognised command offers **Always allow**: that command (e.g. `php artisan migrate:status …`) then runs without asking in that folder and its subfolders. Not offered for shells or inline code (`bash -c`, `node -e`); deleting, pushing, publishing, sensitive files and paths outside your folders always ask. Review and remove rules in Settings → Permissions → Always allowed commands. Syntax checks (`php -l`, `ruby -c`, `node --check`) never need approval. |

Try: *"FRIDAY, create a Flutter application for reading English stories."* · *"Find why the latest build is failing."* · *"Compare the Android and iOS SDKs in these two folders."* · *"Search my previous conversations for the CocoaPods fix."* · *"Summarize today's work."*

## The FRIDAY data directory

Chosen at first launch (default `~/FRIDAY/`). Move it later with **Settings → Memory → Data folder → Move or switch folder…** (FRIDAY copies, verifies and restarts; the old folder is kept), or set `FRIDAY_DATA_DIR`. Turn on **automatic backups** to iCloud Drive or an external disk under Memory → Backup & restore. See [docs/BACKUP_AND_MIGRATION.md](docs/BACKUP_AND_MIGRATION.md).

```
~/FRIDAY/
├── config/
│   ├── settings.json        memory, workspace, agent limits, appearance, log retention
│   ├── providers.json       AI provider/model settings (never contains API keys)
│   └── permissions.json     autonomy level and per-category approval policy
├── brain/                   ← the portable "mind" — plain Markdown you can edit
│   ├── SOUL.md              personality and honesty rules
│   ├── AGENTS.md            operating rules, tool policy, security boundaries
│   ├── USER.md              your background and preferences (sent with every request)
│   ├── MEMORY.md            long-term memory, one bullet per memory (<!-- mem:ID --> markers)
│   ├── memory-index.json    generated summary of what is indexed (safe to delete)
│   ├── daily/YYYY-MM-DD.md  daily log of work, decisions, errors
│   ├── projects/<slug>/     KNOWLEDGE.md + project.json per project
│   ├── skills/<id>/SKILL.md reusable workflows
│   ├── knowledge/           your reference notes (indexed for search)
│   └── backups/             automatic copies of brain files before each change
├── database/friday.sqlite   conversations, tasks, tool runs, approvals, memory index, activity
├── workspace/               projects FRIDAY creates
├── logs/                    redacted JSONL diagnostic logs (retention-pruned)
└── exports/                 backups, conversation/activity exports, trash for deleted files
```

Markdown is the source of truth for memory; SQLite is an index plus metadata and can be rebuilt (**Memory → Re-index**). FRIDAY's own `config/`, `brain/` and `database/` are never accessible to file tools.

## Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Development mode with hot reload |
| `npm run build` | Type-check and build bundles into `out/` |
| `npm start` | Run the built app |
| `npm test` | Unit, integration and UI tests (Vitest, runs on Electron's Node) |
| `npm run test:e2e` | Build, then launch the real app with Playwright |
| `npm run test:live` | Opt-in live tests: `ANTHROPIC_API_KEY=… npm run test:live` (API) and/or `FRIDAY_LIVE_CLAUDE_CODE=1 npm run test:live` (subscription via Claude Code) |
| `npm run typecheck` / `npm run lint` | Strict TypeScript / ESLint |
| `npm run dist:mac` | Unsigned `.app` in `release/` |

## Out of scope for v0.1

Voice (the agent engine is UI-agnostic, so a voice front end can call the same `AgentEngine.send`), additional AI providers (the `AIProvider` interface is ready), semantic/embedding search (the retriever is isolated in `MemoryService.retrieve`), code signing/notarization.
