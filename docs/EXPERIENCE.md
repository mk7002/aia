# The JARVIS layer

Everything here works with either connection (Claude subscription via Claude Code, or an API key). Items marked *(local)* use no model and no tokens.

## Arc reactor core
The animated core (sidebar, dashboard, chat, Quick Ask) shows the assistant's live state:

| State | Looks like | When |
|---|---|---|
| Online | slow breathing, slow rings | idle and connected |
| Thinking | fast rings, long progress arc | waiting for the model |
| Working | fastest inner arc | a tool is running |
| Waiting for you | amber | an approval is pending |
| Speaking | pulsing core | a reply is being read aloud |
| Error | red flicker | the last run failed |
| Not connected | grey | no Claude connection configured |

## Boot sequence *(local)*
Shown once per session per chip and when you load another chip. Every line is real state (chip, memory entries, skills online, connection). Click or press Esc to skip; turn it off in **Settings → Experience**.

## Command palette — ⌘K *(local)*
Jump to any screen, project or conversation, load another memory chip, toggle voice or theme, back up now, open Quick Ask — or type a question and press Enter to ask the assistant in a new conversation. Questions (ending in “?” or three or more words) put **Ask** first; short queries prefer commands.

## Quick Ask HUD — ⌥Space
A floating, always-on-top glass panel over any app (shortcut configurable in **Settings → Experience**; if another app owns the shortcut, Activity says so). Ask, follow up, approve actions inline, Esc to hide, ⤢ to open the conversation in the main window.

## Voice
Replies are read aloud. Code blocks, tables and URLs are summarised, not read. A new request stops speech. There's a **speaker button in the chat header** to turn it on/off, and it pulses while speaking — click it then to stop. Set it up in **Settings → Experience → Voice**. To talk to the assistant, use **macOS Dictation** (press 🌐/fn twice) in the message box or Quick Ask.

Two voice sources:

- **macOS voices** *(default, offline, no tokens):* the built-in `say` voices (text passed on stdin, never a shell arg). Choose voice and speed. To add more — premium "Siri" voices or other languages — go to **System Settings → Accessibility → Spoken Content → Manage Voices**; they then appear in the picker. Note: macOS **Personal Voice** (your on-device voice clone) is **not** usable here — the `say` CLI doesn't expose it (it needs native AVSpeechSynthesizer APIs with a special entitlement).
- **Custom voice service** *(opt-in):* your own text-to-speech service for a specific or cloned voice. Pick the shape (**OpenAI-compatible** `/v1/audio/speech`, or **ElevenLabs** `/v1/text-to-speech/{voiceId}`), the endpoint, voice id, optional model, and API key. **This sends each reply's text to that service** with your key. The key is stored encrypted in the Keychain (`tts_api_key`), never shown back, never put in logs or prompts; FRIDAY synthesises the audio in the main process and the window only plays the returned clip. For a cloned voice, create it in your provider and paste its voice id.

### Using your own (cloned) voice

The only way today is the **Custom voice service** with a cloning provider such as **ElevenLabs**:

1. In ElevenLabs: **Voices → Add a new voice → Instant Voice Clone**, upload/record ~1 minute of yourself, name it.
2. Copy its **Voice ID** and create an **API key**.
3. FRIDAY → Settings → Experience → Voice → **Custom voice service**, shape **ElevenLabs**, endpoint `https://api.elevenlabs.io/v1/text-to-speech/{voiceId}` (keep `{voiceId}` literal), paste the Voice ID and key → **Save** → **Test voice**.

Each reply's text goes to ElevenLabs (their costs apply). The key is stored encrypted and never shown or logged.

**Limitation:** FRIDAY can't clone a voice on its own and can't use macOS Personal Voice. A cloned voice requires an external service you configure, which receives the reply text.

## Briefing and vitals *(local)*
The dashboard greets you by time of day (and name, if set) and builds a status report from FRIDAY's own data: pending approvals, running/failed tasks, uncommitted or unpushed git changes in your projects, proposed memories, routines due in 24 h, follow-ups from your daily notes, backup health and today's token usage. The gauges show real CPU, memory (Activity-Monitor-style), disk and battery figures sampled from this Mac every 3 seconds.

## Routines & reminders
- **Reminder** *(local)* — a macOS notification at a time, once or repeating.
- **Routine** — the assistant runs a request on a schedule (e.g. “every weekday at 9:00, check my repositories for uncommitted work”) in its own conversation, with the usual permissions and approvals. Uses tokens/plan usage each run.

Create them in **Routines** or just ask (“remind me at 6pm to push the release branch”). The agent may set reminders freely; scheduling a routine always asks for your approval. Routines run while FRIDAY is open; anything missed while it was closed runs once at next launch, marked *late*.

## Notifications
When FRIDAY is in the background it notifies you when an approval is needed, a task finishes or fails, and for reminders/routines. Toggle in **Settings → Experience**.

## Motion
**Settings → Experience → Motion**: *Full HUD* (ambient particles and grid, transitions, animated core), *Reduced* (state changes only), *Off*. macOS **Reduce motion** is always respected. The ambient layer runs at ~24 fps and pauses when the window is hidden.

## Claude activity and plan limits

**Sidebar widget.** The widget at the bottom of the sidebar shows how many Claude instances are working right now and how much of your plan is left. Click it to open **Usage → Claude right now**.

**Instances.** Two kinds are counted:
- **Running in FRIDAY:** every request FRIDAY is making to Claude, labelled Chat, Quick Ask, Routine, Memory (proposing memories from imports or sync) or Limits check. These come from the agent engine as events, so they appear and disappear instantly. Click one to open its conversation.
- **Claude Code on this Mac:** other `claude` processes, such as Terminal, VS Code, Cursor, iTerm or JetBrains sessions. FRIDAY's own child processes are excluded.
  - Found locally with `ps` and `lsof`, polled every 5 s while the window is visible. Nothing leaves your Mac.
  - Shows the app, the project folder and how long the session has run.
  - **working** means the process is using CPU right now (≥ 3%: thinking, streaming or running tools); otherwise it's **idle**.

**Background tasks inside each session.** Every Claude Code session can expand to show its background work. The sidebar widget shows the total running ("N background tasks running"), and the session row shows a count.
- **Kinds:** shell commands Claude started with *run in background* (builds, servers, test runs), and **subagents** (with their type, e.g. web-fetch).
- **Statuses:** running, done, failed, stopped (you or Claude stopped it) and interrupted (the session ended first).
- **Detail:**
  - finished tasks show Claude's own summary, e.g. "completed (exit code 0)", for 15 minutes;
  - running shell tasks show when they last wrote output and how much, so a quiet one is easy to spot;
  - each session also shows how many processes it currently has running.

**Where the data comes from.** All of it is local:
- Claude Code's session registry (`~/.claude/sessions/<pid>.json`) supplies Claude's own **busy/idle** status and the session name. FRIDAY reads only the `.json` files there, never the `.key` files.
- The session transcript is followed incrementally. It's read once, then only new lines, so polling an 18 MB transcript every 5 s costs about 30 ms.
- Output files are only checked for size and time, never read. Titles are passed through secret redaction.
- Sessions that aren't in the registry (older Claude Code versions) fall back to CPU use for working/idle.

**Plan limits.** Claude subscriptions don't expose a token balance. Claude Code reports a share used of each window, which is what FRIDAY shows:
- **Current session:** the rolling 5-hour window.
- **This week:** the 7-day window, plus per-model weekly windows if your account has them.
- Shown as "% left" with the reset time. When a limit is reached, a red banner appears.
- The windows are shared by claude.ai, the Claude app, Claude Code and FRIDAY, so usage anywhere moves the bars.

How the numbers are kept current:
- They update for free whenever FRIDAY runs Claude Code: Claude Code emits a `rate_limit_event`, built from the `anthropic-ratelimit-unified-*` headers.
- **Check now** sends one tiny Haiku request (no tools, nothing saved) to get a fresh reading. It costs a negligible amount of plan usage.
- The last reading is saved, so it's shown at launch.
- With an API key there are no plan windows (billing is per token). **Check now** still works if Claude Code is installed and signed in with your Claude account.

## Design system (v2)

**Surfaces.** `.panel` is used for cards, the sidebar and widgets: a soft vertical gradient, a hairline border, an inner top highlight and a blur. Accent color is reserved for what matters: the active nav item, primary actions and live state. A two-tone accent gradient (`--accent` → `--accent-2`) appears on headline numbers and chart lines.

**Sidebar.** A floating inset panel containing:
- a chip switcher;
- **New chat** (⌘N) and **Search or command** (⌘K);
- navigation grouped into Overview, Workspace, Intelligence and System, with a glowing active indicator;
- conversations grouped by Today / Yesterday / Previous 7 days / Older;
- the Claude status card at the bottom.

Collapsed, it becomes an icon rail.

**Dashboard.** A bento grid: status report, then **Token usage** (today with the change vs. yesterday, a 14-day trend, and 7d/30d/all-time totals) beside **Claude live** (session and weekly rings, FRIDAY jobs, sessions and background tasks), then KPI tiles and lists.

**Charts** (`components/charts.tsx`):
- **Area chart:** smooth monotone curve that never overshoots the data, drawn at real pixel width so text stays 11px, with a crosshair and tooltip. It's keyboard accessible: focus it and use ← →. A **Table** view is available.
- **Sparklines** in the KPI tiles.
- **Segmented token-mix bar** with a labelled legend (values and share), so colour is never the only cue.
- **Ranked bars** for models and conversations.
- **Ring meters** for plan headroom. Warning and danger colours appear only near the limit, always with a "% left" label.

The token-mix colours (`--series-1..3`) were checked with a colour-blindness and contrast validator in both themes. All checks pass. Light mode has one low-contrast segment colour, which is why every segment also carries a visible label and value. Chart draw-in animations follow the app's motion setting.

## Picking skills in chat

The message box has a **Skills** button (🪄), or type **/** in an empty box.
- Tick up to 5 skills. Type to search; use ↑ ↓ and Enter; Esc closes the menu.
- Picked skills appear as chips above the text, and you can remove one with ×.
- On send, FRIDAY gives Claude the full instructions of exactly those skills instead of guessing, and follows them in a sensible order (e.g. Correct Grammar, then Translate).
- The sent message shows which skills were used, and **Retry** reuses them.
- Skills that are turned off or awaiting review are listed but can't be picked, and the main process rejects them too.
- With nothing picked, FRIDAY still suggests matching skills automatically.

## Command Center style

Settings → Appearance → **Style**: *Command Center* (default with the dark theme) or *Classic*.

Command Center re-skins every screen (deep navy, glowing cyan hairlines, HUD headings) and turns the Dashboard into a command center. Every panel shows real data, nothing is decorative filler:

| Panel | Source |
|---|---|
| Top bar | System status (from the briefing), live clock, search (⌘K), approvals bell, operator name (“How should I address you?”) |
| AI core overview | Claude connection, memories stored, voice on/off, running agents, armed automations, system load |
| AI core | The orb (live state); click to start a chat |
| Live intelligence feed | The briefing items, tagged ALERT / WARN / INFO / OK |
| Active agents | The chat agent, Claude Code sessions, automations, daily reports, routines, memory |
| Mission timeline | Today’s standup/wrap-up, routines and timed shortcuts, with Done / Due / in Xh Ym |
| System monitor | CPU, RAM, disk |
| Memory insights | Memories, conversations, tasks done (the constellation is decoration) |
| LLM status | The provider in use, model, tokens today, plan limit left |
| Bottom bar | Host, uptime, network, battery · **Talk to …** opens Quick Ask · **Executive briefing** reads the briefing aloud |

Weather and location are not shown: FRIDAY has no source for them and does not make them up.
