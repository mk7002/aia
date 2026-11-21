# Developing FRIDAY

## Toolchain

| Component | Version |
|---|---|
| Electron | 45.2.1 (bundles Node 24.22) |
| electron-vite / Vite | 6.0.0 / 8.3.5 |
| React | 19.3.1 |
| TypeScript | 6.0.3 (strict, `noUncheckedIndexedAccess`) |
| Tailwind CSS | 4.3.3 |
| @anthropic-ai/sdk | 1.3.0 |
| better-sqlite3 | 13.0.3 (rebuilt for Electron's ABI on `npm install`) |
| zod | 4.6.7 |
| Vitest / Testing Library / Playwright | 5.0.5 / 16.3.3 / 1.64.1 |

System Node ≥ 20.19 runs the build tooling. Tests run on **Electron's bundled Node** (`ELECTRON_RUN_AS_NODE=1 electron vitest.mjs`) so better-sqlite3 has one native ABI for tests and the app.

`.npmrc` sets `legacy-peer-deps=true` because npm 10.8's arborist crashes (`Cannot read properties of null (reading 'edgesOut')`) on this dependency graph. If you upgrade npm and the crash is gone, the flag can be removed.

## Commands

```bash
npm install            # installs + rebuilds native deps for Electron (postinstall)
npm run dev            # electron-vite dev server with HMR for the renderer
npm run build          # typecheck (node, web, test configs) + bundles in out/
npm start              # run out/ with Electron
npm test               # all unit/integration/UI tests
npm test -- tests/agent.test.ts       # one file
npm run test:watch
npm run test:e2e       # build + Playwright drives the real Electron app (temp data dir, no API key)
ANTHROPIC_API_KEY=sk-ant-... npm run test:live   # opt-in, calls the real API (small cost)
npm run typecheck
npm run lint
npm run format
npm run dist:mac       # unsigned app bundle in release/mac-arm64/
```

Useful environment variables:

| Variable | Effect |
|---|---|
| `FRIDAY_DATA_DIR` | Use another data directory (tests, experiments) instead of `~/FRIDAY` |
| `ANTHROPIC_API_KEY` | Fallback credential when none is stored |
| `FRIDAY_LIVE_MODEL` | Model for `npm run test:live` |
| `ELECTRON_RUN_AS_NODE` | Set by VS Code's integrated terminal; the npm scripts unset it for app launches |

## Source layout

```
src/
├── shared/            types.ts (domain types) · ipc.ts (IPC contract + channel list)
├── main/
│   ├── index.ts       Electron bootstrap: window, CSP, IPC registration, data dir resolution
│   ├── services/app.ts  FridayApp — composition root, startup/recovery, provider status, dashboard, restore
│   ├── ipc/           handlers.ts (zod schemas + handlers) · dispatch.ts
│   ├── agent/         engine.ts · contextBuilder.ts · approvals.ts
│   ├── providers/     types.ts (AIProvider) · anthropic.ts
│   ├── tools/         registry.ts · types.ts · fileTools.ts · devTools.ts · agentTools.ts · processRunner.ts
│   ├── security/      pathGuard.ts · commandPolicy.ts · permissions.ts
│   ├── brain/         brainStore.ts · memoryService.ts · memoryFile.ts · templates.ts
│   ├── projects/      projectService.ts · detect.ts · fileWalker.ts · toolchains.ts
│   ├── skills/        skillService.ts · builtinSkills.ts
│   ├── backup/        backupService.ts
│   ├── credentials/   credentialStore.ts
│   ├── db/            database.ts · migrations.ts · repos.ts
│   └── core/          errors · redact · logger · settings · paths · diff · util
├── preload/           index.ts (contextBridge) · api.d.ts
└── renderer/          index.html · src/{App.tsx, state/store.ts, lib/, components/, screens/}
tests/                 Vitest suites (+ helpers/, ui/, live/)
e2e/                   Playwright Electron tests
```

## Adding a tool

1. Define it with `defineTool({...})` in `src/main/tools/*Tools.ts`: zod `input` and `output`, `category`, base `risk`, `timeoutMs`, `summarize`, optional `assess` (validate paths with `ctx.services.pathGuard.check`, raise risk, add `preview`), `execute`, and `logInput` if the input contains bulky or sensitive data.
2. Mark output from files/commands/web with `untrusted: true`.
3. Record file changes with `ctx.services.tasks.recordFileChange`.
4. Add it to the exported tool array; `FridayApp` registers it.
5. Add tests in `tests/tools.test.ts` (validation, permission decision, behaviour).

## Adding a provider

Implement `AIProvider` (`src/main/providers/types.ts`). Map your provider's content blocks to `ContentPart` (use `opaque` for blocks that must round-trip), map errors to `FridayError` categories, then select it in `FridayApp.openDb()` based on `settings.ai.provider` (and extend the `provider` enum in `core/settings.ts`).

## Adding a migration

Append to `MIGRATIONS` in `src/main/db/migrations.ts` with the next version. Never edit a released migration. Each migration runs in a transaction; FRIDAY refuses to open databases newer than it knows.

## Testing approach

- `tests/database.test.ts` — schema, migrations (idempotence, rollback, newer-version refusal), corruption recovery, persistence, FTS, transactions, backup API.
- `tests/memory.test.ts` — file format, save/retrieve/edit/delete, restart persistence, hand edits, conflicts and supersession, pending approvals, secret refusal, concurrency, knowledge indexing, safe initialization.
- `tests/provider.test.ts` — real SDK against a fake `fetch` (SSE streams): valid config, missing/invalid credentials, 404 model, rate limits with bounded retry, 5xx, context limit, timeout, abort, interrupted stream, thinking round-trip, structured output, capability rules.
- `tests/security.test.ts` — path traversal, symlink escapes, internal dir protection, forbidden dirs, sensitive files, command classification, permission matrix, process timeouts/cancellation/env sanitisation.
- `tests/tools.test.ts` — registry validation, file tools, overwrite/delete approvals, redaction + untrusted wrapping, search with ignores, terminal permissions/timeouts/cancellation, project creation safeguards, memory tool approvals.
- `tests/agent.test.ts` — full engine with a scripted Claude: chat, no-key operation, memory across restart, selective retrieval, project creation → failing test → fix → passing test with an accurate report, approvals, cancellation, iteration/retry limits, error retry, stream re-issue, prompt injection.
- `tests/backup.test.ts` — backup/restore across installations without secrets, tamper/traversal/newer-schema rejection.
- `tests/skills.test.ts` — built-in skills (everyday + coding), matching, gating of elevated user skills, retirement of removed built-ins.
- `tests/ui/app.test.tsx` — React Testing Library: navigation, chat streaming states, approvals, stop, error display, settings persistence, task cancel.
- `e2e/app.spec.ts` — launches the built app: first-run initialization without a key, renderer isolation, IPC validation, navigation, appearance, chat error, memory persistence across app restarts.
