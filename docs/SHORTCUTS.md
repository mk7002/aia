# Shortcuts

A shortcut is a one-click **Run** button that performs a chain of steps (subtasks) in order. Open **Shortcuts** in the sidebar (Workspace), pin favourites to the Dashboard, run them from ⌘K ("Run: …"), or ask in chat ("run my *Build app from branch* shortcut").

## Create one
**New shortcut** gives three options:
- **Blank:** add your own steps.
- **Describe it to FRIDAY:** Claude drafts the steps from a sentence. Nothing runs until you save and review it.
- **Templates:**

| Template | Steps |
|---|---|
| Fix grammar in clipboard | Get clipboard → Ask FRIDAY (Correct Grammar) → Copy → Notify |
| Translate clipboard | Asks for the language → Get clipboard → Ask FRIDAY (Translate) → Copy → Notify |
| Summarize clipboard | Get clipboard → Ask FRIDAY (Summarize a Document) → Copy → Notify |
| Plan my day | Asks for your tasks → Ask FRIDAY (Plan My Day) → Save to daily note → Speak the top 3 |
| Start my workday | Open calendar and mail → Ask FRIDAY for a briefing → Speak it |
| Build app from branch *(developers)* | Asks for the branch (dropdown of the repo's branches) → git stash (incl. new files) → git switch → git pull → build → find the newest `.apk` → notify with its path |

## Steps
- **Everyday:**
  - Ask FRIDAY, with optional skills;
  - Show notification;
  - Copy to clipboard and Get clipboard text;
  - Open an app, file or website;
  - Speak;
  - Wait;
  - Save to daily note.
- **Files:** Find newest file (glob patterns like `build/**/*.apk`); Show in Finder.
- **Developer:** Git (stash, switch branch, pull, fetch, status); Run command (a program with arguments, no shell, with a time limit).

### Letting Claude do the work
**Ask FRIDAY** (shown with your chip's name, e.g. *Ask JARVIS*) is a full assistant turn, not just a text reply. Claude can use its tools in the shortcut's folder: read files, `git_diff`, `git_log`, search, and run safe commands. So one step can do real work, e.g. review a branch, explain a project, or check a log.

The **Code review a branch** template does this:
1. Fetch the latest branches.
2. Claude reads `git diff base...branch`, the commits and the files involved, and writes a review: summary, issues by severity with `file:line` and fixes, and a verdict. It reviews only; it doesn't edit, switch branches, commit or push.
3. The review is copied to the clipboard.
4. You get a notification.

When it runs, you pick the branch and the base (default `main`). The full conversation is kept in chat as "⚡ Code review a branch". Anything Claude wants to do beyond reading, such as an unusual command, still asks you for approval in that chat.

Each step can be relabelled, moved up or down, removed, or set to **continue if it fails**. Otherwise a failing step stops the shortcut, the remaining steps are skipped, and you get a notification.

## Passing results between steps
Use **Insert** next to a text field to add one of these:
- `{{input.<name>}}`: a value asked when it runs (text, a choice, or a git branch).
- `{{steps.<id>.output}}` or `{{previous}}`: an earlier step's result.
- `{{folder}}`: the shortcut's "works in" folder, set once for all steps.
- `{{date}}`, `{{time}}`.

The review dialog shows these in plain words, e.g. ‹result of step 2›.

## When it runs
- **Progress:** the tile shows live progress and a Stop button. The side panel lists each step's status and output, the **Result** with **Show in Finder** / **Copy** when it's a file, and the run history.
- **Records:** every run is also a Task (with a step-by-step report) and appears in the Activity log.
- **Notifications:** optionally when it finishes, and always when it fails. Notification steps follow Settings → Experience → Notifications.

## Run automatically (triggers)
In the editor, **Run automatically → Add trigger**. A shortcut can have up to 5 triggers:

| Trigger | Example | Steps can use |
|---|---|---|
| **At a time** | Weekdays at 09:30 | |
| **Every few minutes** | Every hour (15 minutes minimum) | |
| **New file in a folder** | A new `*.apk` in `~/Downloads` | `{{trigger.file}}`, `{{trigger.name}}` |
| **New commits on a branch** | `origin/develop` gets commits (fetches every 10 min) | `{{trigger.branch}}`, `{{trigger.commit}}`, `{{trigger.message}}` |
| **When an app opens** | Android Studio | `{{trigger.app}}` |

Examples:
- Code review a branch every weekday at 09:30.
- When an APK lands in Downloads, move it to `Downloads/365Days`.
- When `main` gets new commits, build the debug APK.

Safety:
- Triggers run a shortcut only **after you've reviewed it**. The review dialog lists the triggers too.
- Automatic runs use the inputs' default values. A git branch or choice input must have a default.
- **No pile-ups:**
  - a shortcut never runs twice at once;
  - it runs at most 10 times an hour (then it pauses and tells you);
  - a missed time runs only if FRIDAY opens within 2 hours.
- **Folder triggers:**
  - a file is used only once it has finished downloading;
  - files that were already there are ignored;
  - files the shortcut itself creates in the watched folder don't start it again.
- Watched folders must be ones you allowed with **Choose…**.
- **Automations on/off** at the top of the Shortcuts screen pauses every trigger at once.
- Each run's history shows what started it, e.g. "auto: New file app-debug.apk".

## Folders

Group shortcuts into folders and subfolders, e.g. **Work › Android**, **Writing**, **Home**.

- **Make a folder:** the folder-plus button above the tree; for a subfolder, use **⋯ → New subfolder** on a folder.
- **Put a shortcut in a folder:** drag its tile onto a folder (in the tree, a breadcrumb or a folder card), choose **Move to folder** in its details panel, or type a path in the editor's *Folder* field (`Work/Android`; `/` makes subfolders). New shortcuts made while a folder is open go into that folder.
- **Rename / move a folder:** **⋯ → Rename**, or drag the folder onto another folder (or onto *All shortcuts* to make it top-level). Its subfolders and shortcuts come with it.
- **Remove a folder:** **⋯ → Remove folder**. Nothing is deleted — its shortcuts and subfolders move up one level.
- **Search** looks through every folder (names, descriptions and folder names).
- **Ask FRIDAY:** “move Build 365Days APK into Work/Android”, “what shortcuts are in Work?”. When FRIDAY drafts a shortcut it suggests one of your folders.

Folders only organise shortcuts: moving one never changes what it does, so it doesn't need another review. Up to 5 levels deep.

## Safety
- **Review before the first run.** You see exactly what will happen, with steps that change your Mac marked. **Allow & run** trusts that exact definition. Any change to its steps, inputs or folder requires a new review; renaming, recolouring or pinning doesn't.
- **Hard limits still apply to reviewed shortcuts.** Commands run through FRIDAY's tool layer: no sudo or other blocked programs, and only folders you allowed. **Choose folder…** in the editor is how you allow one (you can remove it later in Settings → Workspace).
- **Values typed at run time can't inject options.** A value can't turn into an option flag (a branch like `--force` is rejected), and commands never run through a shell.
- **Running from chat always asks first.** FRIDAY's `run_shortcut` tool requires approval each time.
- **Each memory chip has its own shortcuts,** which are included in its backups.


## Testing a website

The **Test a website** template runs your automated test cases and has Claude write the conclusion:

1. **Run the test cases** runs `npm test` in the shortcut's folder (for example a Playwright project). It is set to *continue if this fails*: when tests fail, everything the command printed is still passed on.
2. **Write the test report**: Claude reads the results (and `test-results/results.json` if it needs detail) and replies with a verdict (✅ PASS / ⚠️ PASS WITH WARNINGS / ❌ FAIL), a summary table, each failure with its likely cause and a fix, warnings, what was covered, and a conclusion. It is told not to run commands, change files or visit the site.
3. The report is copied to the clipboard and announced in a notification.

Add a trigger (for example every weekday at 09:00) to test the site automatically.

Any failing command step now keeps its output for later steps, so you can also use this with other test runners (`npm test`, `flutter test`, `./gradlew test` and so on).
