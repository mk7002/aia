# Importing your Claude history

FRIDAY can take in what you've already done with Claude, so a chip (FRIDAY, JARVIS, …) starts out knowing your past work. Everything goes into the **currently loaded chip**. To import into JARVIS, load JARVIS first (Memory chips screen).

Open **Memory → Import from Claude**.

## Sources

### 1. Claude app / claude.ai

1. In Claude, go to **Settings → Privacy → Export data**.
2. Claude emails a download link, usually within a few minutes. Download the `.zip`.
3. In FRIDAY, click **Choose Claude export…** and pick the `.zip`. You don't need to unzip it; an unzipped folder or `conversations.json` also works.

What's imported:

| From the export | Becomes |
|---|---|
| `conversations.json`: every chat, with text of attached files | Conversations in FRIDAY's history, with original dates, searchable with FTS (the agent's `search_conversations` tool) |
| `projects.json`: Project descriptions, custom instructions, knowledge documents | Knowledge notes in `knowledge/imported/claude-ai/projects/<name>/`, indexed for retrieval |
| `users.json` and the rest | Ignored |

### 2. Claude Code on this Mac

Click **Choose ~/.claude…**. The picker opens there; press ⌘⇧. to show hidden folders.

| From `~/.claude` | Becomes |
|---|---|
| `projects/*/*.jsonl`: session transcripts | Conversations. Only your messages and Claude's replies are kept. Tool calls and results, thinking, sub-agent threads and injected system reminders are dropped. Titles use Claude Code's session title plus the project folder name. |
| `projects/*/memory/*.md`: Claude Code's per-project memory notes | Knowledge notes in `knowledge/imported/claude-code/<project>/` |
| `CLAUDE.md`: your global instructions | `knowledge/imported/claude-code/CLAUDE.md` |

## Safety

- **Preview first.** Before anything is written, FRIDAY shows counts, the date range and the note titles.
- **Secrets are redacted** on the way in. This covers API keys, tokens, passwords in URLs and private keys.
- **Idempotent.** Each conversation is keyed by its original id, so importing the same export again adds only new conversations and never duplicates.
- **Only what you pick.** The app reads only a path chosen in the macOS picker (enforced in the main process). Zip extraction is limited to `*.json` files in a temporary folder that's deleted afterwards.
- **Imported text is untrusted.** When the agent finds old conversations through search, the excerpts are marked as untrusted data, the same as file and web content.
- Importing doesn't call Claude and costs nothing.

## Distilling long-term memories (optional)

Imported chats are searchable, but they don't become *memories* (things FRIDAY always knows about you) automatically. **Propose memories** does that:

1. FRIDAY sends each imported conversation to Claude, newest first, with a strict instruction. The conversation is condensed to roughly the first 60% and last 35% of a 14k-character budget, with code blocks removed. The instruction is to extract only durable facts about you (preferences, stack, projects, decisions, recurring commands), and never secrets or sensitive personal data.
2. Each result is saved as a **proposed** memory. Proposed memories aren't in `MEMORY.md` and aren't used in prompts.
3. In the **Memories** tab, click **Keep** or **Discard** on each one, or **Keep all**.

Notes:

- Proposals that duplicate an existing memory (similarity ≥ 0.8) or another proposal are skipped.
- Cost: about 1–4k input tokens per conversation at low effort. The screen shows an estimate before you start. With the Claude subscription (Claude Code) this uses plan usage; with an API key it's billed to that key. Start with a small batch. Each run continues with conversations that haven't been distilled yet.
- With Claude Code the call is `claude -p --json-schema … --tools "" --no-session-persistence`: no tools, nothing saved to your Claude Code history, and the API key is never passed.
- It stops on a usage limit or credentials error. You can **Stop** at any time, and already-proposed memories stay.

## Live sync (Memory → Live sync)

Once you've set it up, the chip stays current without any manual imports. Sync state is kept per chip, so JARVIS and FRIDAY sync independently.

### Claude Code: direct, automatic

To turn it on, switch on **Keep in sync automatically** and choose `~/.claude` once. After that, every N minutes (5 min to 4 h; 15 by default), and once shortly after launch:

- Only session files whose modification time changed since the last sync are read. An unchanged history costs about 1 ms.
- New sessions are added.
- Sessions you continued are refreshed: their messages are replaced, they stay searchable, and they're queued for memory proposals again.
- Changed memory notes and `CLAUDE.md` are rewritten into `knowledge/imported/claude-code/`.

**Propose memories from new chats** is optional and off by default. After a sync that brought changes, it proposes memories from up to 10 chats that have been idle for 30+ minutes, so a session still in progress isn't re-read every interval. Proposals still need **Keep**, and this uses tokens (see above).

### Claude app / claude.ai: watched exports

Anthropic provides no API or local copy of claude.ai chat history, so FRIDAY can't read it directly. FRIDAY also won't use your claude.ai login cookies to scrape it: that would mean handling your credentials and going against Claude's terms.

The closest thing is **Watch for new Claude exports**: choose your Downloads folder once. From then on, syncing means requesting an export (Settings → Privacy → Export data, or the **Request export** button) and downloading the zip. Within a minute FRIDAY:

- skips zips modified in the last 15 seconds (still downloading);
- checks each new `.zip` for `conversations.json` without extracting it. Other zips are ignored and never opened again;
- imports it. A later export updates continued chats and adds new ones, without duplicates;
- shows a notification (if notifications are on) and logs the result under **Sync activity**.

Sync folders can only be set with the macOS picker (enforced in the main process, like every other folder FRIDAY gets access to).

## Moving the result

Imported conversations and notes live in the chip folder like everything else, so backups, chip export and data-folder relocation all include them. See [MEMORY_CHIPS.md](MEMORY_CHIPS.md) and [BACKUP_AND_MIGRATION.md](BACKUP_AND_MIGRATION.md).
