// Knowledge graph: entities, relationships and the knowledge records extracted from FRIDAY's history.

export const ENTITY_TYPES = [
  'project',
  'repository',
  'file',
  'function',
  'class',
  'conversation',
  'message',
  'task',
  'bug',
  'commit',
  'decision',
  'feature',
  'skill',
  'person',
  'tool',
  /** An extracted knowledge record (fact, decision, problem, solution, …). */
  'knowledge',
  /** Per-project long-term history summary built by consolidation. */
  'history',
] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const RELATION_TYPES = [
  'PROJECT_CONTAINS_FILE',
  'PROJECT_HAS_REPOSITORY',
  'FILE_REFERENCES_FILE',
  'FILE_DEFINES_SYMBOL',
  'COMMIT_MODIFIES_FILE',
  'COMMIT_BELONGS_TO_PROJECT',
  'TASK_BELONGS_TO_PROJECT',
  'TASK_MODIFIES_FILE',
  'TASK_DEPENDS_ON_TASK',
  'CONVERSATION_DISCUSSES_PROJECT',
  'CONVERSATION_HAS_TASK',
  'DECISION_AFFECTS_FEATURE',
  'DECISION_AFFECTS_PROJECT',
  'DECISION_AFFECTS_FILE',
  'BUG_FIXED_BY_COMMIT',
  'BUG_IN_FILE',
  'SKILL_USED_IN_TASK',
  'KNOWLEDGE_ABOUT',
  'KNOWLEDGE_FROM',
  'SOLUTION_FOR',
  'SIMILAR_TO',
  'CONFLICTS_WITH',
  'SUPERSEDES',
] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

/** How a record came to be. */
export type Provenance =
  /** Copied from FRIDAY's own records (tasks, git, project index): as reliable as the source. */
  | 'derived'
  /** Pattern-based guess (e.g. "fix:" commit → bug); shown with lower confidence. */
  | 'inferred'
  /** Extracted by the model from a conversation or task. */
  | 'extracted'
  /** Recorded by an agent during a task (knowledge_record). */
  | 'agent'
  /** Entered or corrected by the user. */
  | 'user';

export const KNOWLEDGE_CATEGORIES = ['fact', 'preference', 'decision', 'technical', 'problem', 'solution', 'pending_task', 'lesson'] as const;
export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<KnowledgeCategory, string> = {
  fact: 'Fact',
  preference: 'Preference',
  decision: 'Decision',
  technical: 'Technical knowledge',
  problem: 'Problem',
  solution: 'Solution',
  pending_task: 'Pending task',
  lesson: 'Lesson learned',
};

/** Where a record points back to in FRIDAY (for citations and "open source"). */
export interface SourceRef {
  type: 'conversation' | 'message' | 'task' | 'commit' | 'file' | 'memory' | 'project' | 'skill' | 'engineering' | 'knowledge_file' | 'user';
  /** Conversation/message/task/memory/project/skill id, commit sha, or absolute file path. */
  ref: string;
  /** For commits: the repository path. For messages: the conversation id. */
  context?: string;
  label?: string;
}

export type EntityStatus = 'active' | 'archived' | 'deleted';
/** Consolidation flags for the review queue. */
export type ReviewFlag = 'duplicate' | 'conflict' | 'outdated' | 'undocumented';

export interface KgEntity {
  id: string;
  type: EntityType;
  /** Stable identity within the type (e.g. project:<id>, file:<abs path>, commit:<repo>@<sha>). */
  key: string;
  name: string;
  summary: string;
  projectId: string | null;
  category: KnowledgeCategory | null;
  props: Record<string, unknown>;
  sources: SourceRef[];
  confidence: number;
  provenance: Provenance;
  status: EntityStatus;
  flags: ReviewFlag[];
  /** When the thing happened (commit date, task finish, message time); else when it was recorded. */
  observedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface KgEdge {
  id: string;
  type: RelationType;
  fromId: string;
  toId: string;
  projectId: string | null;
  confidence: number;
  provenance: Provenance;
  sources: SourceRef[];
  createdAt: string;
}

export interface KgVersion {
  id: string;
  entityId: string;
  /** The entity as it was before the change. */
  snapshot: KgEntity;
  reason: 'edit' | 'delete' | 'merge' | 'restore' | 'consolidation';
  actor: 'user' | 'consolidation' | 'agent' | 'extraction';
  createdAt: string;
}

export interface KnowledgeQuery {
  text: string;
  projectId?: string | null;
  types?: EntityType[];
  categories?: KnowledgeCategory[];
  since?: string;
  until?: string;
  limit?: number;
  /** Ask the model for related terms (uses tokens; off unless asked). */
  expand?: boolean;
}

export interface KnowledgeHit {
  entity: KgEntity;
  score: number;
  /** Why it matched: keyword, fuzzy, graph (via …), recent, memory, message. */
  reasons: string[];
  /** Graph path from a matched record, when found by traversal. */
  via?: { relation: RelationType; from: string };
}

export interface KnowledgeAnswer {
  query: string;
  intent: 'files_modified' | 'error_seen' | 'decisions' | 'work_done' | 'why' | 'general';
  /** Interpreted filters (time range, project, types). */
  interpreted: { since?: string; until?: string; projectId?: string | null; projectName?: string; types?: EntityType[] };
  hits: KnowledgeHit[];
  /** Matching messages from conversation history (cited, not stored as memories). */
  messages: Array<{ conversationId: string; messageId: string; title: string; snippet: string; createdAt: string }>;
  /** Existing MEMORY.md / knowledge index matches. */
  memories: Array<{ id: string; sourceType: string; path: string; title: string; snippet: string }>;
  tookMs: number;
  /** e.g. "semantic search unavailable: no embeddings backend" */
  notes: string[];
}

export interface GraphSlice {
  nodes: KgEntity[];
  edges: KgEdge[];
  /** More neighbours exist than were returned. */
  truncated: boolean;
}

export interface KnowledgeStats {
  entities: Record<string, number>;
  edges: number;
  knowledge: Record<string, number>;
  review: Record<ReviewFlag, number>;
  lastIndexedAt: string | null;
  lastConsolidatedAt: string | null;
  indexing: boolean;
}

export interface TimelineBucket {
  period: string;
  items: KgEntity[];
}

export interface IndexReport {
  projects: number;
  files: number;
  symbols: number;
  imports: number;
  commits: number;
  tasks: number;
  conversations: number;
  decisions: number;
  findings: number;
  tookMs: number;
}

export interface ConsolidationReport {
  merged: number;
  duplicates: number;
  conflicts: number;
  outdated: number;
  undocumented: number;
  linked: number;
  archived: number;
  histories: number;
  tookMs: number;
}

export interface EntityDetail {
  entity: KgEntity;
  graph: GraphSlice;
  versions: KgVersion[];
}
