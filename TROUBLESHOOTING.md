# Troubleshooting FRIDAY

Start with **Settings → Application → Generate diagnostics** (redacted; also saved to `~/FRIDAY/exports/`), the **Activity** screen (filter by level `error`), and `~/FRIDAY/logs/friday-YYYY-MM-DD.jsonl`.

## Installation and launch

| Symptom | Cause / fix |
|---|---|
| `npm install` fails with `Cannot read properties of null (reading 'edgesOut')` | npm 10 resolver bug. The repo's `.npmrc` sets `legacy-peer-deps=true`; make sure it is present. |
| `better-sqlite3` "was compiled against a different Node.js version" | Run `npx electron-builder install-app-deps` (or `npm install`, which runs it). Run tests with `npm test`, not plain `npx vitest` — tests must run on Electron's Node. |
| `npm run dev` exits immediately or prints Node-style errors from Electron | Your shell has `ELECTRON_RUN_AS_NODE=1` (VS Code's integrated terminal sets it). The npm scripts unset it; if you call `electron` directly, run `unset ELECTRON_RUN_AS_NODE` first. |
| "FRIDAY could not start … failed to open its data directory" | The data dir is not writable. Fix permissions or launch with `FRIDAY_DATA_DIR=/some/writable/dir`. |
| macOS says the app "can't be opened" (release build) | The bundle is unsigned. Right-click → Open, or `xattr -dr com.apple.quarantine release/mac-arm64/FRIDAY.app`. |
| macOS asks to allow access to "FRIDAY Safe Storage" | Expected on first key save/read: the API key is encrypted with a Keychain-held key. Choose *Always Allow*. |

## Claude / API

| Message | Meaning / fix |
|---|---|
| "No Anthropic API key is configured." | Add a key in Settings → AI. A Claude.ai subscription does not include API access. |
| "The Anthropic API key was rejected (401)." | Wrong or revoked key — replace it. |
| "…not permitted to use the requested model or feature (403)." | Workspace permissions in the Anthropic Console; or choose another model. |
| "Credentials are valid, but model "…" is not available to this key." | Use **Load available models** and pick one. |
| "Rate limited by the Anthropic API…" | Wait and retry. FRIDAY retries at most *Retry limit* times (Settings → AI). |
| "The request exceeded the model context window." | Start a new conversation, lower *Conversation history* (Settings → Memory), or attach less. |
| "The response stream was interrupted." | Network drop mid-stream. FRIDAY re-issues once only if nothing had been shown; otherwise use Retry. |
| "Stopped after N iterations (the configured limit)." | Ask FRIDAY to continue, or raise *Max model iterations* (Settings → Permissions). |
| "Task timeout reached" | Raise *Task timeout*, or split the work. |
| Refusal note in a response | The model declined. Fallback (Settings → AI) may already have tried another model. |

## Claude Code (subscription)

| Symptom | Fix |
|---|---|
| "Claude Code is not installed" | Install it (claude.com/claude-code), run `claude` once, then Settings → AI → Check again. FRIDAY searches the login-shell PATH, `~/.claude/local`, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`. |
| "Claude Code is not signed in (or the login expired)" | Run `claude` in Terminal and `/login` with your Claude account. |
| "…does not support the options FRIDAY needs" | `claude update` (v2.1.259 or later). |
| "Your Claude plan’s usage limit was reached" | Wait for the usage window to reset, lower effort, or switch to an API key. |
| "Signed in with … Usage will be billed to that API account" | Claude Code is logged in with a Console/API account instead of your subscription; run `claude auth logout` then sign in with your Claude account. |
| Warning that Claude Code could not connect to FRIDAY's tools | Restart FRIDAY; check Activity for `claude_code.bridge` errors. |

## Tools and permissions

| Symptom | Fix |
|---|---|
| "Path is outside the authorized directories" | Add the directory in Settings → Workspace or as a project (folder picker). |
| "FRIDAY's own configuration, memory and database cannot be modified through file tools" | By design; use the Memory screen or memory tools. |
| "\"flutter\" is not installed or not on PATH" | Install the toolchain. FRIDAY adopts your login shell's PATH at startup; restart FRIDAY after installing. Check Settings → Application → Development toolchains. |
| A command keeps asking for approval | It is classified as high-risk, a dependency install, or destructive. Adjust category modes in Settings → Permissions (mandatory approvals cannot be disabled). |
| "This exact call already failed N times (retry limit)" | FRIDAY stopped repeating an identical failing command. Give it more information or raise the limit. |
| Pipes/redirects don't work in commands | Intentional: commands run without a shell. Ask FRIDAY to use tools (`search_files`, `read_file`) or separate commands. |
| A task shows **interrupted** | FRIDAY was closed mid-task. Review its tool log in Tasks, then ask FRIDAY to continue (Retry re-runs the last message). Interrupted tasks are never resumed automatically. |

## Memory and data

| Symptom | Fix |
|---|---|
| Edits to `MEMORY.md` not reflected | Memory → **Re-index** (also happens at startup). Keep each bullet on one line under a `## Section`. |
| Startup warning about an unreadable memory file | The original was preserved as `*.unreadable-<ts>` next to it and a default restored. Merge any content back manually. |
| Startup warning "database could not be opened … moved to …corrupt-<ts>" | FRIDAY recreated the DB and re-indexed Markdown memory. Conversations/tasks are in the moved file; restore a full backup to recover them. |
| Restore says the archive failed validation | The listed problems (checksum mismatch, unsafe paths, newer schema, missing files) mean the archive is damaged or from a newer FRIDAY. |
| Deleted a file by approval and need it back | `~/FRIDAY/exports/trash/<timestamp>/`. |
| Previous version of a brain file | `~/FRIDAY/brain/backups/` (last 20 versions per file). |
