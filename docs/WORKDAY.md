# Workday Intelligence (Slack + Google Calendar/Meet)

FRIDAY, or whichever chip is loaded (for example JARVIS), reads your Slack and Google Calendar and Meet with your authorization. It:

- finds what you owe people, with the **exact words as evidence**;
- keeps one task list across both sources;
- briefs you in the morning and at the end of the day;
- answers questions about your work.

It is **read-only** towards Slack and Google: it never posts, replies, reacts, edits or creates anything there.

## Architecture

```
Slack Web API ──► SlackClient ─┐                          ┌─► work_tasks (+FTS) ── Briefing / End-of-day
 (user token)                  │  WorkdayService.sync()    │   (dedup, lifecycle)   Search (Ask)
Google Calendar ─► GoogleClient├─► work_messages (enc.) ──►│ extract() ── verified ─┤   Notifications (grouped, quiet hours)
Google Meet API ─┘ (OAuth+PKCE)│   work_meetings (enc.)    │  evidence only         └─► work_items (decisions, blockers…)
                               └── activity log (integration)
```

| Module | File | Role |
|---|---|---|
| Slack connector | `src/main/workday/slack.ts` | auth.test, users.conversations, conversations.history and replies, users.info. Paginated, incremental per conversation, permalinks |
| Google connector | `src/main/workday/google.ts` | Desktop OAuth (PKCE + loopback), token refresh, Calendar events, Meet conference records, transcripts and participants |
| HTTP | `src/main/workday/http.ts` | Retries: 429 honours `Retry-After`, 5xx and network errors back off; the token is only ever in the header |
| Transcript processor + task extraction | `src/main/workday/extraction.ts` | Prompts and checks (below) |
| Deduplication, lifecycle, briefing, search, notifications | `src/main/workday/workdayService.ts` | |
| Encryption at rest | `src/main/workday/crypto.ts` | AES-256-GCM, with the key in the Keychain-backed credential store |
| UI | `src/renderer/src/screens/WorkdayScreen.tsx` | Briefing, My tasks, Meetings, Slack, Pending responses, Timeline, Ask, Connections |

**Reused from FRIDAY:**

- the credential store (Keychain, outside the data folder and its backups, auto-redacted from logs);
- `app.provider.generateStructuredOutput`, using whichever model you selected (Claude API or Claude Code), with nothing hard-coded;
- the notifier;
- the Dashboard briefing feed (overdue, due today, waiting for your reply, tasks to review);
- the time-phrase parser from the knowledge graph;
- the activity log, with a new `integration` category.

## How tasks are extracted (and why they can be trusted)

1. **What gets read from Slack:** only conversations you're a member of. All your DMs and group DMs. In channels, only messages that mention you, that you wrote or reacted to, and the threads around them.
2. **What gets read from meetings:** only meetings with a Google Meet transcript you're allowed to read. Meetings without one are shown as **"Not analyzed"**, and nothing is summarised for them.
3. **What the model returns:** the selected model sorts what it reads into:
   - *task*, *request* (someone waits for your answer), *commitment* or *followup* (your own promises);
   - *decision*, *blocker*, *dependency*, *question*, *discussion*;
   - for meetings, *discussion points*.
4. **The checks in code, after the model:**
   - **Every quote must appear verbatim** in the cited message or transcript line, or the item is dropped.
   - **Tasks must be yours.** Tasks for other people are dropped, and a mention alone isn't a task.
   - **Commitments must quote you,** checked by the exact transcript line, not just the meeting.
   - **"Assigned to you" (explicit)** needs someone else's words. Otherwise the task is **inferred**, with confidence capped at 70%.
5. **Duplicates:** matching tasks from Slack and meetings merge into one, keeping all the evidence. **Conflicting deadlines** are kept side by side and flagged; a different person asking is flagged as **assignment changed**.
6. **Lifecycle:** new → in progress / waiting for response / blocked → completed / cancelled.
   - **Extracted tasks are proposals** until you confirm, edit or dismiss them.
   - **Nothing is ever marked completed automatically.**

## Database (migration v12)

| Table | Contents |
|---|---|
| `work_messages` | Slack messages: channel, sender, timestamp, permalink, thread. The **text is encrypted** (`text_enc`) |
| `work_meetings` | Calendar events: title, time, participants, Meet code, transcript status (`available`, `pending`, `unavailable`, `not_meet`, `error`). The **transcript is encrypted** |
| `work_tasks` (+ `work_tasks_fts`) | The task fields listed below |
| `work_items` | Decisions, blockers, dependencies, open questions and important discussions, with evidence |

`work_tasks` fields:

- kind, title, description, assignee, assigner;
- explicit or inferred, source type and URL;
- evidence (verbatim quote, speaker, time, permalink or event link, transcript position);
- deadline (plus the original words), priority, status, review state, confidence;
- flags, related deadlines, created, updated and completed times.

## Setup

### Slack (user token from your own Slack app)

Slack only sends you back to HTTPS addresses after sign-in, and a desktop app has no HTTPS address of its own. So FRIDAY uses Slack's own install flow for your private app:

1. Go to **api.slack.com/apps** → **Create New App** → **From a manifest**, choose your workspace, and paste the manifest. Copy it from Workday → Connections → "FRIDAY manifest (copy)".
2. **Install to Workspace.** This is Slack's OAuth consent screen; your workspace admin may need to approve.
3. Copy the **User OAuth Token** (`xoxp-…`) into Workday → Connections → Slack → **Connect**.

**User scopes (all read-only):** `channels:history`, `channels:read`, `groups:history`, `groups:read`, `im:history`, `im:read`, `mpim:history`, `mpim:read`, `users:read`, `reactions:read`.

### Google (Desktop OAuth client)

1. In Google Cloud Console, create or select a project and enable the **Google Calendar API** and the **Google Meet REST API**.
2. Under **OAuth consent screen**, add yourself (internal, or a test user).
3. Under **Credentials** → **Create OAuth client ID**, choose **Desktop app**, and copy the client ID and secret.
4. In Workday → Connections → Google, paste both → **Save client** → **Sign in with Google**. Google's consent page opens in your browser, and FRIDAY receives the code on a one-time `127.0.0.1` port (with PKCE and a state check).

**Scopes:**

- `openid`, `email` (to know which participant you are);
- `https://www.googleapis.com/auth/calendar.events.readonly`;
- `https://www.googleapis.com/auth/meetings.space.readonly`.

**Transcripts:** Meet transcripts exist only when transcription was turned on in the meeting (on Workspace editions that support it). FRIDAY reads them through the Meet API; it never records or transcribes anything itself.

### Configuration

No environment variables are needed. Everything is in Workday → Connections:

| Setting | Default | |
|---|---|---|
| Extract tasks automatically after each sync | on | Uses your selected model |
| Read back | 7 days | First sync window |
| Sync interval | 15 min | `settings.workday.syncMinutes` |
| Notifications | all on | New tasks, approaching deadlines, overdue, waiting for reply, changed assignments and deadlines, meeting follow-ups |
| Quiet hours | 21:00–08:00 | Updates are held and sent afterwards as one digest |

## Privacy and security

- **Tokens:**
  - the Slack token, Google tokens and Google client secret are stored with Keychain-backed encryption, outside the data folder and its backups;
  - they are never sent to the screen or to any AI prompt, and are redacted from logs;
  - tests check the database and activity log for them.
- **Encryption at rest:** message text and transcripts are encrypted (AES-256-GCM, with the key in the same Keychain-backed store). Tasks keep short quotes as evidence so they can be searched and shown.
- **Read-only:** the scopes are read-only, and nothing is ever written to Slack or Google.
- **Audit trail:** connections, each sync and its result, extraction counts, task changes and data deletion are all in Activity (`integration`).
- **Controls:**
  - **Disconnect** each service, which deletes its tokens;
  - **Sync now**;
  - **Delete all Workday data**, which removes messages, meetings, tasks, items, sync state and the encryption key.
- **Facts versus AI:**
  - evidence quotes are verbatim and verified;
  - tasks are labelled *assigned to you* or *inferred*, with confidence;
  - AI summaries and answers are labelled AI and written only from the listed items;
  - when nothing supports an answer, it says *"There isn't enough evidence…"*.

## Testing

`tests/workday.test.ts` uses stand-ins for the Slack Web API, Google OAuth, Calendar and Meet, and the model. It covers:

- the extraction rules: verbatim evidence; explicit versus inferred; mentions aren't tasks; other people's tasks are dropped; your own commitments only;
- permalinks, rate-limit retries and incremental Slack sync;
- encrypted storage, and that tokens never leak;
- the OAuth PKCE flow on a real loopback listener;
- missing, pending and non-Meet transcripts;
- merging duplicates across Slack and Meet, conflicting deadlines and reassignment;
- confirming, editing, dismissing and completing tasks;
- the briefing sections, AI summary labelling and the end-of-day report;
- example search questions, including "not enough evidence";
- grouped notifications and quiet hours;
- deleting all data.

`tests/ui/workday.test.tsx` covers confirming tasks, status changes, editing a conflicting deadline, opening evidence, the "not analyzed" label, the Ask answers and the token form.

## Acting on a task

Found tasks aren't a dead end:

- **Draft reply** (on messages waiting for your answer): FRIDAY writes a reply you could send, from the task and the surrounding Slack thread, in your voice. You copy it into Slack and edit before sending — **FRIDAY never posts it**. Leaves `[placeholders]` for facts it doesn't know.
- **Do with JARVIS** (any task): hands the task and its evidence to a new Engineering Mode chat (`/<chip>-mode`), so FRIDAY can investigate and help you do the actual work. The Slack/meeting quotes go in as context, marked as not-instructions.

Both need a Claude connection. Neither writes anything to Slack or Google.

## Known limitations

- **Slack** requires creating your own Slack app and pasting its user token, as above. Enterprise Grid org-wide installs and Slack Connect retention rules aren't specially handled.
- **Meetings** are analysed only when a Meet transcript exists and you may read it. FRIDAY can't summarise a meeting without one, and doesn't try. Zoom and Teams aren't supported.
- **Quality** of extraction depends on the model you selected; the verbatim-evidence check catches invented quotes, not misreadings of real ones. Review proposed tasks.
- **"My manager"** isn't known automatically. Ask by name ("What did Priya ask me…").
- **Read-only:** FRIDAY doesn't reply on Slack for you. That would need write scopes and an approval flow, which are deliberately left out.
- **Volume per sync:** up to 600 unprocessed messages are extracted per pass; very busy workspaces catch up over several syncs.
- **Not tested for real:** testing used stand-in APIs. Nothing has run against a real Slack workspace or Google account yet.
