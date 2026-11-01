# Memory chips

A **memory chip** is a complete, portable mind: one folder containing everything an assistant is and knows.

```
<chip folder>/
├── chip.json        identity: id, name (the assistant's name), description, created date
├── brain/           SOUL.md (personality), AGENTS.md (rules), USER.md (you), MEMORY.md,
│                    daily notes, project knowledge, knowledge files, skills
├── config/          the chip's settings (provider choice, model, permissions, appearance)
├── database/        conversations, tasks, tool history, activity, memory index
├── workspace/       projects this chip created
├── logs/ exports/
```

Exactly one chip is **loaded** at a time. The FRIDAY desktop app is the host; the loaded chip is the mind. Loading another chip hot-swaps it: the current chip is saved and closed, the new one opens, and the window reloads with its name, accent colour, memory and history.

**Shared by all chips (never stored in a chip):** your Anthropic API key or Claude Code login, and the chip library list (`~/Library/Application Support/FRIDAY/chips.json`).

## Using chips — Memory chips screen

| Action | What happens |
|---|---|
| **New chip** | Creates a chip from FRIDAY's default knowledge — personality, operating rules, the 10 built-in skills — personalised with its name ("You are JARVIS…"). Optionally copies your USER.md profile. It inherits how you connect to Claude. Memory, conversations and projects start empty and grow from your interactions. Default location `~/FRIDAY-Chips/<name>` (or pick a folder). |
| **Load** | Hot-swaps to that chip (not allowed while a task is running). |
| **Duplicate** | Forks a chip: copies all of its memory and history into a new chip with a new identity and name; both then learn separately. |
| **Rename** (loaded chip) | Changes the name and description; SOUL.md/AGENTS.md are updated to the new name (backups kept). |
| **Import from backup** | Turns any FRIDAY backup archive into a new chip (validated first). |
| **Add chip folder** | Registers an existing chip folder, e.g. on an external disk or copied from another Mac. |
| **Remove** | Removes the chip from the list. **The folder is never deleted.** |

Your original `~/FRIDAY` becomes the **FRIDAY** chip automatically (only `chip.json` is added).

## Moving a chip to another Mac

A chip *is* a folder, so any of these work:

- Copy the chip folder (FRIDAY closed, or the chip not loaded), then **Add chip folder** on the other Mac.
- Use automatic backups or **Full backup** while the chip is loaded, then **Import from backup** on the other Mac.
- Keep a chip on an external disk and add it on each Mac (load it only on one Mac at a time).

Then sign in once on the new Mac (Claude Code or API key) — credentials are shared by all chips there.
