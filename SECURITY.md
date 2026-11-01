# FRIDAY security model

FRIDAY executes real actions on your Mac. Security is enforced in code, independent of what the model says.

## Trust boundaries

| Boundary | Enforcement |
|---|---|
| Renderer ↔ main | `contextIsolation`, `sandbox: true`, `nodeIntegration: false`, `webSecurity`; preload exposes only `invoke(channel, req)` for whitelisted channels and `onEvent`. Main verifies the sender frame URL, validates every request with a strict zod schema, and returns structured errors. Navigation and new windows are blocked; external links open in the browser. Permission requests (camera, mic, …) are denied. |
| Content Security Policy | `default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'` (header + meta). Markdown is rendered with raw HTML disabled; remote images are not loaded. |
| Renderer → new authority | Directories that grant access (projects, authorized dirs, workspace, data dir, parity inputs) and attachments must come from a **native dialog** the user interacted with; the main process tracks those paths. A compromised renderer cannot authorize arbitrary paths. |
| Model → tools | Only registered tools; inputs validated by zod; every call assessed and decided by the permission engine. The model's plan carries no authority. |
| Files/web/logs → model | Treated as untrusted data: wrapped in `<untrusted_content source="…">` (embedded closing tags neutralised) with a reminder that it cannot change instructions; the system prompt states the same. |

## Claude Code (subscription) provider

- Claude Code's built-in tools (Bash, Read, Edit, …) are disabled with `--tools ""`; its only tools are FRIDAY's, served by a per-run MCP bridge. Web search/fetch are enabled only when web research is switched on.
- The bridge listens on `127.0.0.1` on a random port, requires a random 256-bit bearer token (compared in constant time), rejects any Host header other than its own address (DNS rebinding), and is closed when the run ends.
- `--strict-mcp-config` ignores other MCP servers; the CLI runs in an empty FRIDAY-owned directory with `--setting-sources user`, so a repository's `.claude/settings.json` hooks, `.mcp.json` and `CLAUDE.md` are not loaded. Your own user-level Claude Code settings (e.g. hooks in `~/.claude/settings.json`) still apply.
- The child environment is FRIDAY's allow-list: `ANTHROPIC_API_KEY` and other tokens are not passed, so Claude Code authenticates with your subscription login from the macOS Keychain.
- FRIDAY never reads or copies Claude Code's credentials.

## Credentials

- Stored with Electron `safeStorage` (encryption key in the macOS login Keychain) in `<userData>/credentials.json` (mode 0600) — **outside** `~/FRIDAY`, so never exported. Fallback: `ANTHROPIC_API_KEY` environment variable (read-only).
- Only the main process reads the key; it is never sent to the renderer, written to SQLite, Markdown, logs, diagnostics or prompts.
- The active key is registered with the redactor; known token formats (Anthropic, GitHub, Slack, AWS, Google, bearer tokens, private keys, `password=`/`api_key=` pairs) are redacted from logs, tool output, errors, exports and diagnostics.
- Memory refuses content that looks like a secret; config files that contain one are refused by backup.
- Child processes receive an allow-listed environment (PATH, HOME, toolchain variables); variables such as `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, `NPM_TOKEN` are dropped.
- Replace or remove the key in **Settings → AI**.

## Filesystem

- Authorized roots = workspace + Settings → authorized directories + registered projects.
- `PathGuard` resolves the real path (following symlinks) of the longest existing prefix and rejects anything outside the roots — including `../` traversal and symlinks that escape (for reads *and* for creating new files under a symlinked directory).
- FRIDAY's own `config/`, `brain/`, `database/`, `logs/` are never reachable through file tools (only via dedicated memory tools and screens).
- `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.kube`, `~/.docker`, Keychains, cookies, `~/.config/gh`, `~/.config/anthropic` are always forbidden, even if a parent is authorized.
- Sensitive files (`.env*`, keys/certs, keystores, `.npmrc`, `.netrc`, `local.properties`, credentials JSON) require approval to read.
- `write_file` refuses existing files unless `overwrite` is set; overwriting a file that existed before the task needs approval (with a diff preview). Deletes always need approval and move items to `exports/trash/<timestamp>/` instead of unlinking.
- File walking never follows symlinked directories.

## Terminal

- `run_command` takes a program and an argv array — **no shell**, so `;`, `|`, `&&`, `$()` and globbing are inert.
- Classification is conservative (allow-list, not block-list):
  - **prohibited** (never run): `sudo`, `su`, `doas`, `security`, `csrutil`, `spctl`, `launchctl`, `diskutil`, `dd`, `mkfs`, `nvram`, `tccutil`, … and program names containing shell metacharacters;
  - **destructive** (always ask): `rm`, `chmod`, `chown`, `kill*`, `find -delete/-exec`, `git reset --hard`, `git clean`, branch deletion, discarding changes;
  - **external** (always ask): `git push`, `npm publish`, pod trunk, notarization/upload tools, `curl`/`wget`/`ssh`/`scp`;
  - **high** (ask): shells, interpreters running scripts or inline code, `npx`, unknown programs, any command referencing absolute paths outside authorized roots;
  - **deps** (ask by default): `npm/pnpm/yarn install|add`, `flutter/dart pub get|add`, `pod install`, `brew/pip/gem install`, …;
  - **execute** (auto in balanced mode): tests, builds, analyzers, linters, read-only git, read-only utilities.
- Timeouts (per command and per task); cancellation kills the whole process group (SIGTERM, then SIGKILL); output is bounded (head + tail).
- The working directory must be inside an authorized root.

## Permission engine

`security/permissions.ts` decides `allow | ask | deny` from the tool's category, the assessed risk and your settings:

- **Mandatory (no setting can relax):** prohibited → deny; destructive, external/publish, core-instruction changes, sensitive files, overwriting pre-existing content → ask; elevated-risk commands → ask (dependency installs and network commands can be explicitly opted in).
- **Configurable:** per-category `allow | ask | deny` for file changes, commands, dependency installs, network commands, git commits; autonomy `cautious` (ask for every change), `balanced` (default hybrid policy), `autonomous` (also saves preferences without asking).
- Denials are final: the model is told not to work around them.

## Memory and instructions

- Permanent global preferences/conventions require approval (except in autonomous mode); with automatic memory off, every memory write requires approval.
- `SOUL.md`/`AGENTS.md`/`USER.md` changes by the agent go through `propose_instruction_change`, which always requires approval and shows a diff; every brain write keeps a backup.
- User-authored skills that request elevated permissions or ship extra files are disabled until you enable them; enabling records the reviewed content hash and any later change disables the skill again.

## Logging and privacy

- Activity log and JSONL logs are redacted before writing; tool inputs log only metadata for file contents; output stored per tool call is truncated (20 KB).
- Retention is configurable; activity export and diagnostics are redacted.
- Web research is off by default. When enabled, searches run through Anthropic's server-side tools and fetched pages are treated as untrusted.
- FRIDAY never hides its actions: every tool call, approval and file change is visible in the task and activity screens.

## Known limitations

- The app is not code-signed or notarized.
- Web search/fetch (when enabled) is gated by the Settings switch, not per request, because Anthropic executes those tools server-side.
- Commands classified as `execute` (e.g. `npm test`, `./gradlew test`) run project-defined scripts; they are trusted to the same degree as the project itself. Use cautious autonomy for untrusted repositories.
- Static policy cannot know every program's semantics; unknown programs therefore require approval.

## Reporting

This is a personal project. If you find a bypass, add a failing test in `tests/security.test.ts` or `tests/tools.test.ts` and fix the policy.
