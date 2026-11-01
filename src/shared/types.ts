// Domain types shared by the main process and the renderer.
// These are plain data shapes only — no Node or DOM dependencies.

export type ISODate = string;

// ---------------------------------------------------------------- errors

export type ErrorCategory =
  | 'config'
  | 'credentials'
  | 'provider'
  | 'rate_limit'
  | 'network'
  | 'timeout'
  | 'validation'
  | 'permission'
  | 'not_found'
  | 'conflict'
  | 'tool'
  | 'cancelled'
  | 'storage'
  | 'internal';

export interface FridayErrorInfo {
  category: ErrorCategory;
  message: string;
  details?: string;
  retryable: boolean;
  suggestedAction?: string;
  taskId?: string;
  tool?: string;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: FridayErrorInfo };

// ---------------------------------------------------------------- settings

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type AutonomyLevel = 'cautious' | 'balanced' | 'autonomous';
export type PermissionMode = 'allow' | 'ask' | 'deny';

export type AIProviderId = 'anthropic' | 'claude-code';

export interface AISettings {
  /** 'anthropic' = Claude API with an API key; 'claude-code' = local Claude Code CLI signed in with a Claude subscription. */
  provider: AIProviderId;
  model: string;
  /** Model alias or name passed to Claude Code (--model). Empty = the account's default. */
  claudeCodeModel: string;
  maxOutputTokens: number;
  effort: Effort;
  requestTimeoutMs: number;
  maxRetries: number;
  /** Server-side refusal fallback (Anthropic beta). */
  refusalFallback: boolean;
  /** Anthropic server-side web search/fetch. Off unless explicitly enabled; billed per use. */
  webResearch: boolean;
}

export interface MemorySettings {
  autoSave: boolean;
  /** Maximum retrieved memory snippets injected into a request. */
  retrievalLimit: number;
  /** Approximate token budget for retrieved context. */
  retrievalTokenBudget: number;
  /** Number of prior conversation messages to include. */
  historyMessages: number;
}

export interface WorkspaceSettings {
  /** Default directory for projects FRIDAY creates. Empty → <dataDir>/workspace. */
  defaultWorkspace: string;
  /** Additional directories FRIDAY may access. */
  authorizedDirectories: string[];
  /** Directory/file names never indexed or searched. */
  excludedNames: string[];
  maxIndexedFiles: number;
}

export interface PermissionSettings {
  autonomy: AutonomyLevel;
  fileWrite: PermissionMode;
  terminal: PermissionMode;
  dependencyInstall: PermissionMode;
  externalAccess: PermissionMode;
  gitWrite: PermissionMode;
}

export interface AgentSettings {
  maxIterations: number;
  taskTimeoutMs: number;
  commandTimeoutMs: number;
  maxToolRetries: number;
}

export interface AppearanceSettings {
  theme: 'dark' | 'light';
  accent: 'cyan' | 'blue' | 'violet';
  fontSize: 'small' | 'medium' | 'large';
  sidebarCollapsed: boolean;
}

export interface LogSettings {
  retentionDays: number;
}

export interface BackupSettings {
  /** Folder (outside the data directory) that receives automatic full backups. Empty = off. */
  autoBackupDir: string;
  frequency: 'off' | 'daily' | 'weekly';
  /** Number of automatic backups to keep in autoBackupDir. */
  keep: number;
}

export interface Settings {
  version: 1;
  ai: AISettings;
  memory: MemorySettings;
  workspace: WorkspaceSettings;
  permissions: PermissionSettings;
  agent: AgentSettings;
  appearance: AppearanceSettings;
  logs: LogSettings;
  backup: BackupSettings;
}

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] };

// ---------------------------------------------------------------- app status

export interface ClaudeCodeStatus {
  found: boolean;
  path: string | null;
  version: string | null;
  loggedIn: boolean;
  authMethod: string | null;
  email: string | null;
  message: string;
}

export interface ProviderStatus {
  provider: AIProviderId;
  configured: boolean;
  credentialSource: 'keychain' | 'environment' | 'claude-code' | 'none';
  claudeCode?: ClaudeCodeStatus;
  lastCheck?: { ok: boolean; at: ISODate; message: string; model?: string };
  secureStorageAvailable: boolean;
}

export interface ChipIdentity {
  id: string;
  name: string;
  description: string;
  createdAt: ISODate;
}

export interface ChipInfo extends ChipIdentity {
  path: string;
  active: boolean;
  /** The folder exists and contains FRIDAY data. */
  available: boolean;
  lastLoadedAt: ISODate | null;
  accent: AppearanceSettings['accent'] | null;
}

export interface AppInfo {
  chip: ChipIdentity;
  version: string;
  dataDir: string;
  electron: string;
  node: string;
  platform: string;
  startupWarnings: string[];
}

// ---------------------------------------------------------------- conversations

export type MessageRole = 'user' | 'assistant';

export interface Conversation {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: ISODate;
  updatedAt: ISODate;
  messageCount?: number;
}

export interface ToolActivity {
  id: string;
  tool: string;
  summary: string;
  status: ToolExecutionStatus;
  risk: RiskLevel;
  startedAt: ISODate;
  finishedAt?: ISODate;
  output?: string;
  error?: string;
}

export interface WebSource {
  title: string;
  url: string;
  retrievedAt: ISODate;
}

export interface Message {
  id: string;
  conversationId: string;
  role: MessageRole;
  text: string;
  createdAt: ISODate;
  taskId: string | null;
  status: 'complete' | 'error' | 'cancelled' | 'streaming';
  error?: FridayErrorInfo;
  tools?: ToolActivity[];
  sources?: WebSource[];
  memoryRefs?: MemoryRef[];
  usage?: { inputTokens: number; outputTokens: number };
}

export interface MemoryRef {
  id: string;
  source: string;
  title: string;
}

// ---------------------------------------------------------------- agent run events

export type AgentPhase =
  | 'idle'
  | 'searching_memory'
  | 'thinking'
  | 'calling_model'
  | 'streaming'
  | 'running_tool'
  | 'waiting_approval'
  | 'finished'
  | 'error'
  | 'cancelled';

export type AgentEvent =
  | { type: 'phase'; runId: string; conversationId: string; phase: AgentPhase; detail?: string }
  | { type: 'text_delta'; runId: string; conversationId: string; text: string }
  | { type: 'message_saved'; runId: string; conversationId: string; message: Message }
  | { type: 'tool_started'; runId: string; conversationId: string; activity: ToolActivity }
  | { type: 'tool_finished'; runId: string; conversationId: string; activity: ToolActivity }
  | { type: 'approval_requested'; runId: string; conversationId: string; approval: Approval }
  | { type: 'approval_resolved'; runId: string; conversationId: string; approval: Approval }
  | { type: 'task_updated'; runId: string; conversationId: string; task: Task }
  | { type: 'memory_used'; runId: string; conversationId: string; refs: MemoryRef[] }
  | { type: 'run_finished'; runId: string; conversationId: string; status: 'complete' | 'error' | 'cancelled'; error?: FridayErrorInfo }
  | { type: 'conversation_updated'; conversation: Conversation };

// ---------------------------------------------------------------- tasks

export type TaskStatus = 'pending' | 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled' | 'interrupted';

export interface PlanStep {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed' | 'skipped';
  note?: string;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  conversationId: string | null;
  projectId: string | null;
  plan: PlanStep[];
  progress: number;
  iterations: number;
  retryCount: number;
  error: FridayErrorInfo | null;
  finalReport: string | null;
  createdAt: ISODate;
  startedAt: ISODate | null;
  finishedAt: ISODate | null;
  updatedAt: ISODate;
}

export type ToolExecutionStatus = 'pending' | 'awaiting_approval' | 'running' | 'succeeded' | 'failed' | 'denied' | 'cancelled';

export interface ToolExecution {
  id: string;
  taskId: string | null;
  conversationId: string | null;
  tool: string;
  input: unknown;
  output: string | null;
  status: ToolExecutionStatus;
  risk: RiskLevel;
  error: string | null;
  exitCode: number | null;
  durationMs: number | null;
  createdAt: ISODate;
  finishedAt: ISODate | null;
}

export interface FileChange {
  id: string;
  taskId: string | null;
  path: string;
  kind: 'created' | 'modified' | 'deleted' | 'moved';
  detail: string | null;
  createdAt: ISODate;
}

export interface TaskDetail {
  task: Task;
  tools: ToolExecution[];
  fileChanges: FileChange[];
  approvals: Approval[];
}

// ---------------------------------------------------------------- permissions & approvals

export type RiskLevel = 'read' | 'write' | 'execute' | 'high' | 'destructive' | 'external' | 'prohibited';

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired';

export interface Approval {
  id: string;
  taskId: string | null;
  conversationId: string | null;
  tool: string;
  summary: string;
  reason: string;
  risk: RiskLevel;
  input: unknown;
  status: ApprovalStatus;
  createdAt: ISODate;
  resolvedAt: ISODate | null;
}

// ---------------------------------------------------------------- memory & knowledge

export type MemoryKind = 'preference' | 'fact' | 'decision' | 'command' | 'convention' | 'context';
export type MemoryStatus = 'active' | 'superseded' | 'pending_approval';

export interface MemoryEntry {
  id: string;
  kind: MemoryKind;
  content: string;
  scope: 'global' | 'project';
  projectId: string | null;
  source: string;
  status: MemoryStatus;
  supersededBy: string | null;
  createdAt: ISODate;
  updatedAt: ISODate;
  lastUsedAt: ISODate | null;
  useCount: number;
}

export interface KnowledgeHit {
  id: string;
  sourceType: 'memory' | 'brain' | 'daily' | 'project' | 'knowledge' | 'skill' | 'conversation';
  path: string | null;
  title: string;
  snippet: string;
  score: number;
  refId: string | null;
}

export interface BrainFile {
  /** Path relative to the brain directory, e.g. "USER.md" or "daily/2026-11-01.md". */
  path: string;
  name: string;
  category: 'core' | 'daily' | 'project' | 'knowledge' | 'skill';
  size: number;
  updatedAt: ISODate;
  protected: boolean;
}

export interface MemoryConflict {
  existing: MemoryEntry;
  similarity: number;
}

export interface MemorySaveResult {
  entry: MemoryEntry;
  conflicts: MemoryConflict[];
  superseded: string[];
}

// ---------------------------------------------------------------- projects

export interface Project {
  id: string;
  name: string;
  description: string;
  path: string;
  technologies: string[];
  buildCommands: string[];
  testCommands: string[];
  status: 'active' | 'archived';
  createdByFriday: boolean;
  excludes: string[];
  createdAt: ISODate;
  updatedAt: ISODate;
  lastActivityAt: ISODate | null;
  indexedAt: ISODate | null;
  fileCount: number;
}

export interface ProjectDetail {
  project: Project;
  knowledge: string;
  knowledgePath: string;
  conversations: Conversation[];
  tasks: Task[];
  knownIssues: string[];
}

// ---------------------------------------------------------------- skills

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  whenToUse: string;
  tools: string[];
  permissions: string[];
  enabled: boolean;
  builtIn: boolean;
  requiresReview: boolean;
  path: string;
  updatedAt: ISODate;
  lastRunAt: ISODate | null;
  runCount: number;
  failureCount: number;
}

export interface SkillDetail extends SkillSummary {
  body: string;
}

// ---------------------------------------------------------------- activity

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type ActivityCategory = 'provider' | 'tool' | 'file' | 'permission' | 'project' | 'memory' | 'task' | 'system' | 'approval' | 'backup';

export interface ActivityLog {
  id: string;
  level: LogLevel;
  category: ActivityCategory;
  action: string;
  summary: string;
  details: unknown;
  taskId: string | null;
  createdAt: ISODate;
}

export interface ActivityQuery {
  search?: string;
  category?: ActivityCategory;
  level?: LogLevel;
  taskId?: string;
  limit?: number;
  before?: ISODate;
}

// ---------------------------------------------------------------- dashboard

export interface DashboardData {
  recentConversations: Conversation[];
  activeTasks: Task[];
  recentCompletedTasks: Task[];
  recentProjects: Project[];
  recentActivity: ActivityLog[];
  pendingApprovals: Approval[];
  counts: { conversations: number; memories: number; projects: number; tasksCompleted: number; tasksFailed: number };
  provider: ProviderStatus;
  storage: { dataDirBytes: number; databaseBytes: number; workspaceBytes: number };
}

// ---------------------------------------------------------------- toolchains

export interface ToolchainInfo {
  name: string;
  command: string;
  available: boolean;
  version: string | null;
  hint: string | null;
}

// ---------------------------------------------------------------- backup

export interface BackupManifest {
  format: 'friday-backup';
  formatVersion: 1;
  appVersion: string;
  createdAt: ISODate;
  scope: 'full' | 'memory';
  schemaVersion: number;
  files: Array<{ path: string; size: number; sha256: string }>;
}

export interface TokenTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  calls: number;
}

export interface UsageSummary {
  today: TokenTotals;
  last7Days: TokenTotals;
  last30Days: TokenTotals;
  allTime: TokenTotals;
  /** Last 14 local days, oldest first (days without usage are included with zeros). */
  daily: Array<TokenTotals & { date: string }>;
  byModel: Array<TokenTotals & { provider: string; model: string }>;
  byConversation: Array<TokenTotals & { conversationId: string; title: string }>;
  since: ISODate | null;
}

export interface AutoBackupStatus {
  enabled: boolean;
  dir: string | null;
  frequency: BackupSettings['frequency'];
  lastBackupAt: ISODate | null;
  lastBackupPath: string | null;
  lastError: string | null;
  nextDueAt: ISODate | null;
  backups: Array<{ path: string; bytes: number; createdAt: ISODate }>;
}

export interface DataFolderInfo {
  /** The folder the user picked. */
  chosen: string;
  /** Where the data directory would live (the chosen folder itself if empty, else <chosen>/FRIDAY). */
  proposedDataDir: string;
  /** The chosen location already contains FRIDAY data (brain/ + database/). */
  hasFridayData: boolean;
  /** The location is inside a cloud-synced folder (iCloud Drive, Dropbox, Google Drive, OneDrive). */
  cloudSynced: boolean;
  /** Why this folder cannot be used, if it cannot. */
  problem: string | null;
}

export interface BackupValidation {
  valid: boolean;
  manifest: BackupManifest | null;
  problems: string[];
}

// ---------------------------------------------------------------- SDK parity

export type ParityStatus =
  | 'equivalent'
  | 'partially_equivalent'
  | 'missing_android'
  | 'missing_ios'
  | 'behavior_differs'
  | 'manual_verification';

export interface SymbolEvidence {
  name: string;
  kind: 'class' | 'function' | 'property' | 'event' | 'constant';
  signature: string;
  params: string[];
  file: string;
  line: number;
  container: string | null;
}

export interface ParityRow {
  feature: string;
  kind: SymbolEvidence['kind'];
  android: SymbolEvidence | null;
  ios: SymbolEvidence | null;
  status: ParityStatus;
  evidence: string;
  severity: 'high' | 'medium' | 'low' | 'info';
  recommendation: string;
  confidence: 'high' | 'medium' | 'low';
}

export interface ParityReport {
  id: string;
  androidPath: string;
  iosPath: string;
  createdAt: ISODate;
  stats: {
    androidFiles: number;
    iosFiles: number;
    androidSymbols: number;
    iosSymbols: number;
    byStatus: Record<ParityStatus, number>;
  };
  rows: ParityRow[];
  notes: string[];
}
