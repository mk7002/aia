# Engineering Mode

Engineering Mode turns FRIDAY (or JARVIS, or whichever chip is loaded) into a careful software engineering team. Start a request with `/friday-mode` and FRIDAY:

- picks the workflow;
- plans the work;
- delegates to specialist agents;
- implements, tests and reviews;
- reports with evidence: what was proposed, what ran, and what was verified.

It is inspired by Andrej Karpathy's coding guidelines ([multica-ai/andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills)) and [pstack](https://github.com/cursor/plugins/tree/main/pstack) (MIT). The instructions were rewritten for FRIDAY's own tools.

It uses what FRIDAY already has:

- the skills system;
- the model backend you selected (Claude API or Claude Code), with nothing hard-coded;
- the tool registry, permission engine, approvals and audit log;
- tasks with plans, and the execution report built from what actually ran.

## Commands

**The commands carry the loaded chip's name.** With JARVIS loaded you type `/jarvis-mode`, `/jarvis-review`, `/jarvis-verify` and so on; with FRIDAY, `/friday-mode`. The Skills screen, the `/` picker, message chips and the Engineering screen show the same names ("JARVIS Engineering Mode"), and the model is told to suggest them. `/friday-…` keeps working on every chip. Behind the scenes the skill ids stay `friday-*`, so skills work on every chip and survive a chip switch or export. A chip whose name has spaces gets hyphens: "Mark II" → `/mark-ii-mode`.

The table below uses FRIDAY's names.

Type a command at the start of a chat message, in Quick Ask, or in a routine or shortcut prompt. You can also pick it from the `/` menu in the composer. Each command is a skill in `brain/skills/<id>/SKILL.md`. Every skill has these sections: Purpose, Input requirements, Execution workflow, Expected output and Verification criteria. Edit a skill there, or in the Skills screen, to change how it works.

| Command | Use it for | Example |
|---|---|---|
| `/friday-mode` | Any non-trivial engineering request. FRIDAY picks the workflow: feature, bug fix, architecture, refactor, code review, test generation, performance, security audit, platform parity or documentation | `/friday-mode the login screen crashes on an empty password — reproduce, fix and verify` |
| `/friday-architect` | Design before code: options, data shapes, files, phases | `/friday-architect add offline caching to the stocks API client` |
| `/friday-investigate` | Reproduce a bug and find the root cause with evidence | `/friday-investigate why does the Android build fail since yesterday?` |
| `/friday-swarm` | Split work into independent slices for parallel agents, then one report | `/friday-swarm review every module under src/ for error handling` |
| `/friday-review` | Independent review by a Reviewer agent, plus a Security agent when relevant | `/friday-review review my uncommitted changes in ~/code/myapp` |
| `/friday-verify` | Run the real tests, build, lint and typecheck, and report exit codes | `/friday-verify run the tests and build for ~/code/stocks/site-tests` |
| `/friday-refactor` | Restructure without behaviour change, with tests green before and after | `/friday-refactor split ShortcutsScreen into smaller components` |
| `/friday-security` | Security audit covering secrets, injection, unsafe commands and file access, auth, and dependencies | `/friday-security audit the PHP API in ~/code/stocks/api` |
| `/friday-blast-radius` | What a change could break beyond its diff, with the key safety fact proven by a run | `/friday-blast-radius what could renaming Task.finalReport break?` |
| `/friday-why` | Why code is the way it is, from commits, docs and memory, with inferences labelled | `/friday-why why does the scheduler use a 2-hour grace window?` |
| `/friday-reflect` | Turn a successful workflow into a reusable skill, saved only with your approval | `/friday-reflect save what we just did as a skill` |
| `/friday-mode` (workflow: platform parity) | Compare Android, iOS, Flutter, React Native and Web, with a feature matrix and file references. The workflow is defined in the `friday-parity` skill | `/friday-mode compare login and payments across ~/code/app-android, ~/code/app-ios and ~/code/app-flutter` |

You can combine commands, for example `/friday-mode /friday-verify …`. Only skills that are enabled are recognised as commands. Anything else after `/` stays ordinary text.

## The principles

`friday-principles` loads automatically with every engineering command, for FRIDAY and for every agent it delegates to:

1. Think before coding.
2. Understand the existing code before modifying it.
3. Prefer simple solutions.
4. Make minimal, targeted changes.
5. Don't touch unrelated files.
6. Never assume a fix works without verification.
7. Follow the project's conventions.
8. Identify edge cases first.
9. Explain important architectural decisions.
10. Never claim success without evidence.

Every outcome is labelled **Proposed**, **Executed** or **Verified**. Edit `brain/skills/friday-principles/SKILL.md` to change the rules; the edited version is what loads from then on.

## The pipeline

1. **Understand** — restate the goal and the smallest change that meets it.
2. **Inspect** — look at the project and the relevant code.
3. **Identify** — list the files and dependencies involved.
4. **Workflow** — pick the workflow.
5. **Plan** — write the plan.
6. **Approvals** — FRIDAY asks you before risky actions.
7. **Implement** — make the changes.
8. **Test** — run the project's tests.
9. **Review** — get an independent review.
10. **Verify** — run the checks again after the last change.
11. **Report** — write the final report.
12. **Reflect** — offer to save the workflow as a skill.

FRIDAY records each stage with the `engineering_stage` tool. Every record is a **checkpoint**.

## Specialist agents

`delegate_agents` runs agents with these roles:

| Role | Tools |
|---|---|
| Architect | read-only, plus memory search |
| Developer | read, plus write **only the files assigned to it**, plus commands |
| Reviewer | read-only |
| Tester | read, plus commands, with no source edits |
| Security | read-only |

FRIDAY is the orchestrator. Each agent:

- is a real model loop: a Claude API conversation, or **its own Claude Code process**;
- gets its role instructions, the principles, the orchestrator's shared context and its brief;
- makes every tool call through FRIDAY's registry, with the same permissions, approvals and audit log;
- can't delegate further, commit, push or delete.

**Parallel only when it is safe:**
- Read-only agents run in parallel.
- Developers run in parallel only when each has its own, non-overlapping files. Otherwise they run one after another.
- Testers run one at a time, after the developers, because builds share output folders.

The tool result and the report say whether a batch *actually* ran in parallel. Reviewer and Security findings are recorded with severity, `file:line` and detail.

**Isolation:** FRIDAY separates agents through file ownership that it enforces. It does not create separate git worktrees; that is not supported. Writes outside an agent's assigned files are refused before the tool runs.

## Engineering screen

Sidebar → **Engineering** lists sessions. A session shows:

- the task, workflow and stage pipeline;
- the execution plan, labelled Proposed or Executed;
- the agents, each with status, parallel or sequential, tool calls, owned files and report;
- **Tests & build**: every test, build, lint, typecheck or audit command FRIDAY actually ran, with its exit code. "Verified" only means it exited 0;
- review findings;
- modified files;
- the stage history and the full tool log;
- pending approvals, which you can approve right there;
- the final report.

Actions:

- **Stop** a running session.
- **Resume from checkpoint** continues an interrupted, failed or stopped session in its conversation. The model gets the saved workflow, stage, plan, files changed, agent results, findings and checks.
- **Roll back** puts every file the session changed back to its original, after you confirm. Files the session created go to FRIDAY's trash, not deleted.

If FRIDAY quits mid-task, the session shows as **interrupted** next time.

## Safety

- All existing rules apply unchanged:
  - approval for destructive commands, pushes and publishing, overwriting files that existed before, and sensitive files;
  - authorized directories only;
  - secrets are redacted and never passed to Claude Code.
- Before the first change to each file, FRIDAY keeps a copy of the original under `<data folder>/engineering/<session>/`. Files over 10 MB, and folders, are noted as "can't restore"; deleted folders are still in FRIDAY's trash.
- Agent reports reach the orchestrator marked as untrusted data, to be checked rather than obeyed.
- `save_skill`, used by `/friday-reflect`, shows you the exact content or diff and needs your approval. A saved skill that asks for terminal, network, git or dependency permissions stays disabled until you review it in Skills.

## Cross-platform analysis

`platform_inventory <folder>` finds the platforms present and where each one lives:

| Platform | Detected from |
|---|---|
| Android | `AndroidManifest.xml`, or a Gradle file applying `com.android.*` |
| iOS | `.xcodeproj`, `Podfile` or `Package.swift` |
| Flutter | a `pubspec.yaml` with the Flutter SDK |
| React Native | a `package.json` with `react-native` |
| Web | a `package.json` with React, Vue, Angular, Svelte, Next, Nuxt, Vite or Solid |

For each platform it counts source and test files. The parity workflow then compares features, behaviour, API handling, lifecycle and tests, with file references on both sides. It marks a feature "missing" only after a search found nothing.

## Limitations

- Agents can't run in separate git worktrees; separation is by file ownership.
- Rollback restores files only, not git history, installed dependencies or anything a command changed outside the tracked file tools.
- Resume restarts from the last checkpoint with a summary; it does not replay a half-finished tool call.
- The quality of the review and reasoning depends on the model you selected; FRIDAY guarantees the process and the evidence, not the conclusions.
