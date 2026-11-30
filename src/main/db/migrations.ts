export interface Migration {
  version: number;
  name: string;
  sql: string;
}

// Migrations are append-only. Never edit a released migration — add a new one.
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
CREATE TABLE kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL UNIQUE,
  technologies TEXT NOT NULL DEFAULT '[]',
  build_commands TEXT NOT NULL DEFAULT '[]',
  test_commands TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_by_friday INTEGER NOT NULL DEFAULT 0,
  excludes TEXT NOT NULL DEFAULT '[]',
  file_count INTEGER NOT NULL DEFAULT 0,
  indexed_at TEXT,
  last_activity_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE project_files (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  language TEXT,
  PRIMARY KEY (project_id, rel_path)
);

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_conversations_updated ON conversations(updated_at DESC);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('pending','running','awaiting_approval','completed','failed','cancelled','interrupted')),
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  progress REAL NOT NULL DEFAULT 0,
  iterations INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  final_report TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_tasks_status ON tasks(status, updated_at DESC);

CREATE TABLE task_steps (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','in_progress','done','failed','skipped')),
  note TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_task_steps_task ON task_steps(task_id, idx);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'complete',
  error TEXT,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_messages_conversation ON messages(conversation_id, created_at);

CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='rowid', tokenize='porter unicode61');
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;
CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TABLE tool_executions (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  message_id TEXT,
  tool TEXT NOT NULL,
  input TEXT NOT NULL,
  output TEXT,
  status TEXT NOT NULL,
  risk TEXT NOT NULL,
  error TEXT,
  exit_code INTEGER,
  duration_ms INTEGER,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX idx_tool_exec_task ON tool_executions(task_id, created_at);

CREATE TABLE file_changes (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('created','modified','deleted','moved')),
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_file_changes_task ON file_changes(task_id);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  tool TEXT NOT NULL,
  summary TEXT NOT NULL,
  reason TEXT NOT NULL,
  risk TEXT NOT NULL,
  input TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','denied','expired')),
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX idx_approvals_status ON approvals(status, created_at DESC);

CREATE TABLE memories (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('global','project')),
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','superseded','pending_approval')),
  superseded_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_memories_status ON memories(status, updated_at DESC);

CREATE VIRTUAL TABLE memories_fts USING fts5(content, kind UNINDEXED, content='memories', content_rowid='rowid', tokenize='porter unicode61');
CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts(rowid, content, kind) VALUES (new.rowid, new.content, new.kind);
END;
CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content, kind) VALUES ('delete', old.rowid, old.content, old.kind);
END;
CREATE TRIGGER memories_au AFTER UPDATE OF content, kind ON memories BEGIN
  INSERT INTO memories_fts(memories_fts, rowid, content, kind) VALUES ('delete', old.rowid, old.content, old.kind);
  INSERT INTO memories_fts(rowid, content, kind) VALUES (new.rowid, new.content, new.kind);
END;

-- Provenance and usage of memories (which conversation created it, which messages used it).
CREATE TABLE memory_sources (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  relation TEXT NOT NULL CHECK (relation IN ('created_from','used_by','superseded')),
  source_type TEXT NOT NULL,
  source_ref TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_memory_sources_memory ON memory_sources(memory_id);

-- Searchable index of the markdown brain (daily notes, project knowledge, knowledge files, skills).
-- The markdown files are the source of truth; this table is rebuilt from them.
CREATE TABLE knowledge_chunks (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  path TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  project_id TEXT,
  file_mtime_ms INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_knowledge_path ON knowledge_chunks(path);

CREATE VIRTUAL TABLE knowledge_fts USING fts5(title, content, content='knowledge_chunks', content_rowid='rowid', tokenize='porter unicode61');
CREATE TRIGGER knowledge_ai AFTER INSERT ON knowledge_chunks BEGIN
  INSERT INTO knowledge_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
END;
CREATE TRIGGER knowledge_ad AFTER DELETE ON knowledge_chunks BEGIN
  INSERT INTO knowledge_fts(knowledge_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
END;
CREATE TRIGGER knowledge_au AFTER UPDATE ON knowledge_chunks BEGIN
  INSERT INTO knowledge_fts(knowledge_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
  INSERT INTO knowledge_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
END;

CREATE TABLE skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  built_in INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  approved_hash TEXT,
  last_run_at TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE skill_runs (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  status TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE activity_logs (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL,
  category TEXT NOT NULL,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  details TEXT,
  task_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_activity_created ON activity_logs(created_at DESC);
CREATE INDEX idx_activity_category ON activity_logs(category, created_at DESC);

CREATE TABLE parity_reports (
  id TEXT PRIMARY KEY,
  android_path TEXT NOT NULL,
  ios_path TEXT NOT NULL,
  report TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: 'usage_events',
    sql: `
-- One row per model call (API) or per Claude Code run, for the token usage views.
CREATE TABLE usage_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_usage_created ON usage_events(created_at);
CREATE INDEX idx_usage_conversation ON usage_events(conversation_id);
`,
  },
  {
    version: 3,
    name: 'schedules',
    sql: `
-- Reminders and scheduled FRIDAY requests (routines).
CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('reminder','prompt')),
  title TEXT NOT NULL,
  prompt TEXT NOT NULL DEFAULT '',
  next_run_at TEXT NOT NULL,
  repeat TEXT NOT NULL CHECK (repeat IN ('none','hourly','daily','weekdays','weekly')),
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT,
  last_status TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_schedules_due ON schedules(enabled, next_run_at);
`,
  },
  {
    version: 4,
    name: 'conversation_import_source',
    sql: `
-- Where a conversation came from (NULL = created in FRIDAY), for idempotent imports.
ALTER TABLE conversations ADD COLUMN source TEXT;
ALTER TABLE conversations ADD COLUMN external_id TEXT;
CREATE UNIQUE INDEX idx_conversations_external ON conversations(source, external_id) WHERE external_id IS NOT NULL;
`,
  },
  {
    version: 5,
    name: 'conversation_model',
    sql: `
-- Per-conversation model choice, stored as "<provider>:<model>" (NULL = Settings default).
ALTER TABLE conversations ADD COLUMN model TEXT;
`,
  },
  {
    version: 6,
    name: 'remove_sdk_parity',
    sql: `
-- The SDK parity analyzer was removed from the product.
DROP TABLE IF EXISTS parity_reports;
`,
  },
  {
    version: 7,
    name: 'shortcuts',
    sql: `
-- One-click shortcuts (chains of steps) and their run history.
CREATE TABLE shortcuts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  definition TEXT NOT NULL,
  approved_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_run_at TEXT,
  last_status TEXT
);
CREATE TABLE shortcut_runs (
  id TEXT PRIMARY KEY,
  shortcut_id TEXT NOT NULL REFERENCES shortcuts(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  run TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX idx_shortcut_runs ON shortcut_runs(shortcut_id, started_at DESC);
`,
  },
  {
    version: 8,
    name: 'challenges',
    sql: `
-- N-day habit challenges; the definition and daily check-ins are stored as JSON.
CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    version: 9,
    name: 'daily_reports',
    sql: `
-- Morning standups and end-of-day wrap-ups (Markdown plus the facts they were written from).
CREATE TABLE daily_reports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  day TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_daily_reports ON daily_reports(kind, day DESC);
`,
  },
  {
    version: 10,
    name: 'engineering_sessions',
    sql: `
-- Engineering Mode sessions: workflow, pipeline stage, agents, findings and file snapshots
-- (JSON in data). A session spans one or more tasks (resumes add a task).
CREATE TABLE engineering_sessions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT,
  status TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_engineering_updated ON engineering_sessions(updated_at DESC);
CREATE TABLE engineering_tasks (
  task_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES engineering_sessions(id) ON DELETE CASCADE
);
`,
  },
  {
    version: 11,
    name: 'knowledge_graph',
    sql: `
-- Knowledge graph built from FRIDAY's own records (projects, files, git, tasks, conversations,
-- skills, memories) plus extracted knowledge records. Existing memory tables are untouched.
CREATE TABLE kg_entities (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  project_id TEXT,
  category TEXT,
  props TEXT NOT NULL DEFAULT '{}',
  sources TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL,
  provenance TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  flags TEXT NOT NULL DEFAULT '[]',
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (type, key)
);
CREATE INDEX idx_kg_entities_project ON kg_entities(project_id, type, status);
CREATE INDEX idx_kg_entities_observed ON kg_entities(observed_at DESC);
CREATE INDEX idx_kg_entities_category ON kg_entities(category, status);

CREATE VIRTUAL TABLE kg_fts USING fts5(name, summary, content='kg_entities', content_rowid='rowid', tokenize='porter unicode61');
CREATE TRIGGER kg_ai AFTER INSERT ON kg_entities BEGIN
  INSERT INTO kg_fts(rowid, name, summary) VALUES (new.rowid, new.name, new.summary);
END;
CREATE TRIGGER kg_ad AFTER DELETE ON kg_entities BEGIN
  INSERT INTO kg_fts(kg_fts, rowid, name, summary) VALUES ('delete', old.rowid, old.name, old.summary);
END;
CREATE TRIGGER kg_au AFTER UPDATE OF name, summary ON kg_entities BEGIN
  INSERT INTO kg_fts(kg_fts, rowid, name, summary) VALUES ('delete', old.rowid, old.name, old.summary);
  INSERT INTO kg_fts(rowid, name, summary) VALUES (new.rowid, new.name, new.summary);
END;

CREATE TABLE kg_edges (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  from_id TEXT NOT NULL REFERENCES kg_entities(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES kg_entities(id) ON DELETE CASCADE,
  project_id TEXT,
  confidence REAL NOT NULL,
  provenance TEXT NOT NULL,
  sources TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  UNIQUE (type, from_id, to_id)
);
CREATE INDEX idx_kg_edges_from ON kg_edges(from_id);
CREATE INDEX idx_kg_edges_to ON kg_edges(to_id);

-- Every edit, merge or delete keeps the previous state (restorable).
CREATE TABLE kg_versions (
  id TEXT PRIMARY KEY,
  entity_id TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_kg_versions_entity ON kg_versions(entity_id, created_at DESC);
`,
  },
  {
    version: 12,
    name: 'workday',
    sql: `
-- Workday Intelligence: Slack messages and Google Calendar/Meet meetings (bodies and transcripts
-- encrypted at rest), tasks extracted from them with evidence, and other work items.
CREATE TABLE work_messages (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  channel_type TEXT NOT NULL,
  thread_ts TEXT,
  ts TEXT NOT NULL,
  user_id TEXT,
  user_name TEXT,
  permalink TEXT,
  text_enc TEXT NOT NULL,
  mentions_me INTEGER NOT NULL DEFAULT 0,
  from_me INTEGER NOT NULL DEFAULT 0,
  reply_count INTEGER NOT NULL DEFAULT 0,
  processed INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT NOT NULL
);
CREATE INDEX idx_work_messages_time ON work_messages(sent_at DESC);
CREATE INDEX idx_work_messages_channel ON work_messages(channel_id, ts);

CREATE TABLE work_meetings (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT,
  organizer TEXT,
  participants TEXT NOT NULL DEFAULT '[]',
  html_link TEXT,
  meet_code TEXT,
  conference_record TEXT,
  transcript_status TEXT NOT NULL,
  transcript_enc TEXT,
  analysis TEXT,
  analyzed_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_work_meetings_start ON work_meetings(start_at DESC);

CREATE TABLE work_tasks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  assignee TEXT,
  assigner TEXT,
  assignment TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_url TEXT,
  evidence TEXT NOT NULL DEFAULT '[]',
  deadline TEXT,
  deadline_text TEXT,
  priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'new',
  review TEXT NOT NULL DEFAULT 'proposed',
  confidence REAL NOT NULL,
  flags TEXT NOT NULL DEFAULT '[]',
  related TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX idx_work_tasks_status ON work_tasks(review, status, deadline);

CREATE VIRTUAL TABLE work_tasks_fts USING fts5(title, description, assigner, content='work_tasks', content_rowid='rowid', tokenize='porter unicode61');
CREATE TRIGGER work_tasks_ai AFTER INSERT ON work_tasks BEGIN
  INSERT INTO work_tasks_fts(rowid, title, description, assigner) VALUES (new.rowid, new.title, new.description, new.assigner);
END;
CREATE TRIGGER work_tasks_ad AFTER DELETE ON work_tasks BEGIN
  INSERT INTO work_tasks_fts(work_tasks_fts, rowid, title, description, assigner) VALUES ('delete', old.rowid, old.title, old.description, old.assigner);
END;
CREATE TRIGGER work_tasks_au AFTER UPDATE OF title, description, assigner ON work_tasks BEGIN
  INSERT INTO work_tasks_fts(work_tasks_fts, rowid, title, description, assigner) VALUES ('delete', old.rowid, old.title, old.description, old.assigner);
  INSERT INTO work_tasks_fts(rowid, title, description, assigner) VALUES (new.rowid, new.title, new.description, new.assigner);
END;

-- Decisions, blockers, open questions, dependencies and important discussions (not tasks).
CREATE TABLE work_items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '[]',
  related_task TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_work_items_kind ON work_items(kind, created_at DESC);
`,
  },
];

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;
