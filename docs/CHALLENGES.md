# Challenges

Habit challenges in the style of the 365Days (DayForge) app, built into FRIDAY. Open **Challenges** in the sidebar (Workspace).

## What a challenge is
- **Tracking:**
  - **Yes / No** ("No sugar"), or
  - **A number** with a target: *at least* ("≥ 4,000 steps", "≥ 20 pages") or *at most* ("≤ 2 hours of screen time").
- **Length:** 7, 14, 21, 30, 66, 90, 100 or 365 days, any custom number, or forever. It starts on any date.
- **Schedule:** every day, chosen days of the week (Mon–Fri, weekends, Mon/Wed/Fri…), or every N days.
- **Reminders:** at one or more times, with an optional message. They only fire if you haven't checked in yet that day, and never more than two hours late.
- **Notes:** a "why it matters" note, which the coach uses.

## Daily use
- **Today** shows:
  - a ring for today's progress;
  - a 7-day strip (pick a past day to fill it in);
  - one row per challenge due that day: **✓ done / ✕ missed / skip**, or for numbers **−/+** and a box to type an exact value.
- **Perfect day:** when everything due is done, you get a 🏆 toast.
- **Details** (click a challenge):
  - current and best streak, success rate, days left, and a progress bar;
  - a **calendar heatmap** (done, partial, missed, rest). Click any past day to change it or add a note.
  - your notes, and Edit / Duplicate / Archive / Delete.
- **All challenges:** cards with progress, streak and success, plus archived ones.
- **Insights:**
  - active challenges, best streak, 30-day success, perfect days;
  - a daily completion chart;
  - a leaderboard;
  - **Weekly review with coach**.

## How the numbers work (same rules as 365Days)
- **Numbers:** a value below an *at least* target counts as **partial**. Zero counts as missed.
- **Today:** it doesn't count against you until it's finished: done, or explicitly marked missed.
- **Streaks and success rate:** skipped days and days off the schedule are ignored. Unfilled past days count as missed.

## FRIDAY extras
- **Plan with FRIDAY:** describe a goal ("Run a 10k by March", "Sleep better"). Claude suggests 1–4 small challenges with realistic targets, schedules, reminder times and a one-line "why". You pick which to start, and can edit them first. Nothing is saved until you choose.
- **From chat:**
  - **Create:** "Start a 30-day reading challenge, 20 pages a day, remind me at 9pm" (`create_challenge`).
  - **Check in:** "I walked 5,200 steps today", "add 2 glasses of water", "I skipped the gym today" (`check_in_challenge`).
  - **Ask:** "How are my challenges going?" (`list_challenges`).
- **Ask coach:** opens a chat where Claude reviews your last two weeks (including your notes), says what's working and what's slipping, and suggests specific adjustments.
- **Dashboard:** today's challenges with one-tap check-ins.
- **Morning briefing:** "3 of 4 challenges left today".
- **Reminders** arrive as FRIDAY notification banners. Clicking one opens that challenge.
- **Each memory chip has its own challenges,** which are included in its backups.
