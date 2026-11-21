# Daily standup and wrap-up

**Sidebar → Daily.** FRIDAY (or the loaded chip) writes two short reports from what you actually did.

## Morning standup (default 09:00, weekdays)
Covers everything since your last working day (on Monday it looks back to Friday):
- **Yesterday:** your git commits in registered projects (only yours, by your `git config user.email`), tasks finished with FRIDAY, shortcuts that ran, Claude Code sessions per project, and chats.
- **Today:** what you said should come first in last night's wrap-up, open work, and today's challenges.
- **Blockers:** failed tasks and shortcuts, or "None".

Press **Copy** to paste it into Slack.

## Day wrap-up (default 18:00, weekdays)
- **Done today:** the same sources as the standup.
- **Still open:**
  - per repository: uncommitted files and commits not pushed;
  - **stashes older than 3 days** (possibly forgotten; restore with `git stash pop`);
  - failed tasks;
  - challenges not checked in.
- **Tomorrow:** a suggestion, plus the box **"What's first tomorrow?"**. Your answer goes to the top of the next standup.

A one-line wrap-up is also added to your daily note, if automatic memory updates are on.

## Settings
In the **Automatically** card on the Daily screen you can turn each report on or off, change its time, and pick its days. You get a notification when one is ready. If FRIDAY was closed at that time, the report is written when it opens, up to 3 hours late.

## How it's written
- **With Claude connected:** Claude writes it from the facts only. Commit messages and titles are treated as data, not instructions.
- **Without Claude:** FRIDAY's own plain summary of the same facts is used.
- **Claude Code sessions:** only project folder names are read, never conversation content.

## From chat
"What's my standup?", "give me my wrap-up", or "write a fresh standup".
