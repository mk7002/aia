# Knowledge Graph and Memory Intelligence

FRIDAY's knowledge graph connects what FRIDAY already records:

- projects, files, functions and classes;
- git commits;
- tasks and their file changes;
- conversations;
- skills;
- decisions from memory;
- Engineering Mode findings;
- knowledge records extracted from finished work.

It **extends** the existing memory. It doesn't replace it.

## Architecture

```
 FRIDAY records (SQLite)                    Knowledge graph (SQLite, migration v11)
 ───────────────────────                    ──────────────────────────────────────
 projects, project_files ─┐                 kg_entities  (+ kg_fts full-text index)
 tasks, file_changes ─────┤  GraphIndexer   kg_edges
 conversations ───────────┼───────────────► kg_versions  (every edit / merge / delete)
 skills, skill_runs ──────┤  (deterministic)
 memories (decisions) ────┤                        ▲   ▲
 engineering_sessions ────┤                        │   │ record() / extract()  (dedup, confidence)
 git log (per repo) ──────┘                        │   │
                                                   │   KnowledgeService ── consolidation (6 h)
 MEMORY.md, KNOWLEDGE.md, daily notes ─ memories_fts, knowledge_fts (unchanged)    │
                                                   │                                  └─ insights → briefing
                        KnowledgeRetriever ◄───────┴── keyword + fuzzy + graph + project/time/source filters
                              │                        (+ pluggable SemanticIndex, + optional AI query expansion)
          ┌───────────────────┼───────────────────────────┐
     Knowledge screen   knowledge_query tool        Engineering Mode context + agents
```

**What is reused rather than duplicated:**

- **Memory:** MEMORY.md and the `memories` table remain the source of truth for permanent memory. The graph never writes to them. **Save to memory** goes through the normal `memory.save` flow, with its approval rules.
- **Search indexes:** the existing full-text indexes (`memories_fts`, `knowledge_fts`, `messages_fts`) are queried together with the graph.
- **Model calls:** extraction and query expansion use `app.provider.generateStructuredOutput`, the same model you selected, with no provider hard-coded.
- **Proactive layer:** the briefing gets the new insights, so they show in the Dashboard feed and the Executive briefing.

**Swappable storage:** the `GraphStore` interface (`src/main/knowledge/graphStore.ts`) is the only thing services use. `SqliteGraphStore` is the current implementation and can be swapped later.

## Schema

`kg_entities`

| Column | Notes |
|---|---|
| `type` | project, repository, file, function, class, conversation, message, task, bug, commit, decision, feature, skill, person, tool, knowledge, history |
| `key` | Stable identity, unique per type: project id, absolute file path, `<repo>@<sha>`, `<file>#<symbol>`, … |
| `name`, `summary` | Searched by `kg_fts` (FTS5, porter) |
| `project_id` | Scope; never crossed by project queries |
| `category` | For knowledge records: fact, preference, decision, technical, problem, solution, pending_task, lesson |
| `sources` | JSON list of source references to the original record: conversation, message, task, commit (+ repo), file, memory, project, skill or engineering session |
| `confidence` | 0–1 |
| `provenance` | `derived` (from FRIDAY's records), `inferred` (pattern-based guess), `extracted` (model), `agent` (recorded during a task), `user` (entered or corrected by you) |
| `status` | active, archived (kept, hidden), deleted (soft, restorable) |
| `flags` | Review queue: duplicate, conflict, outdated, undocumented |
| `observed_at` | When it happened: commit date, task finish, … |

`kg_edges`: `type`, `from_id`, `to_id`, `project_id`, `confidence`, `provenance`, `sources`, unique per (type, from, to).

**Relationships:**

| Relationship | Meaning |
|---|---|
| PROJECT_CONTAINS_FILE, PROJECT_HAS_REPOSITORY | Project structure |
| FILE_REFERENCES_FILE | Relative imports (TS/JS, Dart incl. `package:`, Python) |
| FILE_DEFINES_SYMBOL | Classes and functions (TS/JS, Kotlin, Java, Swift, Dart, Python, Go) |
| COMMIT_MODIFIES_FILE, COMMIT_BELONGS_TO_PROJECT | Git history |
| TASK_BELONGS_TO_PROJECT, TASK_MODIFIES_FILE, TASK_DEPENDS_ON_TASK | Tasks (dependencies come from resumed Engineering sessions) |
| CONVERSATION_DISCUSSES_PROJECT, CONVERSATION_HAS_TASK | Conversations |
| DECISION_AFFECTS_FEATURE / _FILE / _PROJECT | Decisions |
| BUG_FIXED_BY_COMMIT, BUG_IN_FILE | Bugs |
| SKILL_USED_IN_TASK | Skills |
| KNOWLEDGE_ABOUT, KNOWLEDGE_FROM, SOLUTION_FOR | Knowledge records |
| SIMILAR_TO, CONFLICTS_WITH, SUPERSEDES | Consolidation |

`kg_versions`: the entity's snapshot before each edit, merge, delete or restore, the reason, and who made the change (you, consolidation, an agent or extraction).

## How records are made

1. **Indexing (deterministic, no tokens)** runs 20 s after start, every 30 min, after each task, and from **Re-index**.
   - **Only authorized folders:** it indexes registered projects inside authorized folders, and skips files that may hold secrets (`.env`, keys, credentials).
   - **Unverified guesses are labelled:** a commit like `fix: …` becomes a **bug marked inferred (60%)**, never a confirmed fact.
   - **Nothing is deleted:** files that leave a project are archived.
2. **Knowledge records**, in the 8 categories, come from four places:
   - decisions in memory, which are copied, with the memory staying the source of truth;
   - Engineering review findings;
   - the `knowledge_record` tool, used by agents;
   - **extraction** (off by default, because it uses tokens): after engineering and tool-heavy tasks, or from **Extract knowledge** on a task or conversation.

   Extraction stores at most 15 items per source, drops items under 0.4 confidence, redacts secrets, and runs once per source. Not every message becomes memory.
3. **Deduplication:**
   - a near-duplicate in the same project and category is **merged**, keeping all sources, the higher confidence, a seen count and a version;
   - **decisions are never merged**: they are linked with SIMILAR_TO and flagged for review;
   - **your corrections are never overwritten** by automatic passes.

## Retrieval

`knowledge:query` (Knowledge screen) and the `knowledge_query` tool combine six methods:

1. **Keyword:** FTS5 over graph records, plus the existing memory, knowledge and message indexes.
2. **Semantic:** a pluggable `SemanticIndex`. **No embeddings backend is registered**, because the Claude API and Claude Code don't provide embeddings. The answer says so. **Expand with AI** asks the model for related terms instead, using a few tokens.
3. **Fuzzy:** token similarity over recent records, which handles typos and word forms.
4. **Graph traversal:** from the best matches, it follows the relationships the question is about.
5. **Project filter:** with a project, only that project's records plus global ones. The project is detected from the question ("…in billing") when not given.
6. **Time and source filters:** "today", "yesterday", "this/last week", "this/last month", "last N days/weeks/months", "in March", "since 2026-10-01"; plus types and categories.

Every result carries how it was found ("keyword", "graph via COMMIT_MODIFIES_FILE from …") and its sources, for citations.

### Example queries

| Question | Intent | What it does |
|---|---|---|
| Why did we change notification handling in Android? | why | Decisions, commits and conversations about notifications, linked to the files they affect |
| Which files were modified when we implemented inbox support? | files_modified | Finds the task or commit, then follows TASK_MODIFIES_FILE / COMMIT_MODIFIES_FILE (and conversation → task → files) |
| Have we encountered this error before? NullPointerException in … | error_seen | Problems, bugs, fixes (SOLUTION_FOR, BUG_FIXED_BY_COMMIT) and past messages with the error text |
| What architectural decisions affect this module? | decisions | Decisions linked to the module's files, features, symbols or project |
| What work was completed on this project last month? | work_done | Completed tasks and commits in that month, for that project |

## Consolidation

Runs every 6 hours, or from **Consolidate**, and never overwrites:

- **Duplicates:** non-decisions merge into the older record; the newer is archived with `mergedInto` and versions. Decisions and your records are only flagged.
- **Conflicts:** decisions in the same project on the same topic where one reverses or replaces the other ("Use Redux…" against "Stop using Redux; use Zustand…") get a CONFLICTS_WITH link (inferred, 50%) and a flag.
- **Outdated:** records about files that no longer exist.
- **Undocumented decisions:** extracted or agent decisions not found in this project's memories or KNOWLEDGE.md.
- **Related records:** records that mention code by file or class name are linked to it.
- **History:** one record per project summarising commits, tasks, decisions and problems per month.
- **Retention** (Settings → Knowledge, default 365 days): old, low-confidence records that were never seen again are **archived**, not deleted. Decisions and your own records never are.

**You stay in control.** On the Knowledge screen you can correct a record (it becomes provenance `user`), delete it (soft, restorable), restore any version, dismiss review flags, or save it to MEMORY.md.

## Engineering Mode and briefing

- **Before engineering work:** `/friday-mode` (or `/jarvis-mode`) gets up to 8 relevant records from **the same project only**, cited, within about 4,500 characters:
  - previous decisions;
  - related files;
  - similar bugs and their fixes;
  - conventions.
- **Agents:** each `delegate_agents` batch shares up to 6 such records with every agent, and agents can call `knowledge_query`. You can turn this off in the Knowledge settings.
- **Briefing:** the Dashboard feed and Executive briefing now report:
  - recurring problems (3 or more similar in 60 days);
  - conflicting, outdated and undocumented decisions;
  - unfinished tasks that touch files changed this week;
  - two engineering sessions changing the same file.

## Safety

- **Existing data:** existing memories and MEMORY.md are untouched; a test verifies it. The migration only adds tables, and the backups already cover the whole data folder.
- **No silent deletes:** nothing is ever hard-deleted. Your deletes are soft and versioned, and model tools can't delete.
- **Provenance:** every record has its source and confidence. Guesses are labelled `inferred` or `extracted`, and edges from them are drawn dashed in the graph.
- **Secrets:** secret-bearing files are never indexed, and text is redacted before storing or sending. There are no embeddings, so nothing is sent to a vector store.
- **Folder permissions:** only registered projects inside authorized folders are indexed; removing the authorization stops it.
- **No cross-project leakage:** project queries, Engineering context, agent context, duplicate detection, conflict detection and the undocumented check all stay within one project. Tests cover each.

## Performance

Benchmark from `tests/knowledge.test.ts` (Apple Silicon, synthetic graph of 20,000 entities and 60,000 edges):

| Operation | Time |
|---|---|
| Insert 20k entities + 60k edges (one transaction) | 2.7 s |
| Keyword query, project-scoped | 3 ms |
| "Which files were modified…" query (with graph traversal) | 5 ms |
| Time-range query | 3 ms |
| Global query | 3 ms |
| Neighbours of one node (60) | 6 ms |
| Timeline (one project, by month) | 2 ms |

Real project: indexing a small repository (4 files, 2 commits) took 30 ms.

**Keeping large graphs usable:**

- **Lazy loading:** the graph view only loads the selected record's neighbourhood (up to 80 relationships) and expands a node when you double-click it.
- **Caps:**
  - 220 nodes in the graph view;
  - 5,000 files per project, with 3,000 parsed;
  - 300 commits per repository.
- **Re-parsing only when needed:** only files that changed since the last pass are re-parsed.

## Limitations

- No semantic or embedding search, because no backend FRIDAY uses provides embeddings. A `SemanticIndex` can be plugged in when one is available.
- Symbols and imports are found with regular expressions per language, not a compiler. Unusual syntax can be missed, and Kotlin/Java/Swift imports (package-based) aren't linked.
- Bugs inferred from commit messages and conflicts between decisions are heuristics. They are labelled and flagged for review, not treated as facts.
- Extraction quality depends on the model you selected, and it's off unless you turn it on.
- People are only recorded where explicit (commit author names, kept on the commit). There is no separate people directory.
