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
  accent: 'cyan' | 'blue' | 'violet' | 'custom';
  /** Used when accent is 'custom' (#rrggbb). */
  customAccent: string;
  fontSize: 'small' | 'medium' | 'large';
  sidebarCollapsed: boolean;
  /** 'command': the Command Center look (navy, glowing panels, HUD dashboard). Dark theme only. */
  style: 'command' | 'classic';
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

export interface ExperienceSettings {
  /** How FRIDAY addresses you in greetings (e.g. "Milind", "sir"). Empty = no name. */
  addressAs: string;
  /** 'full' = ambient HUD animations, 'reduced' = essential motion only, 'off' = none. */
  animations: 'full' | 'reduced' | 'off';
  /** Show the boot sequence when a chip loads. */
  bootSequence: boolean;
  voice: {
    /** Speak FRIDAY's replies aloud. */
    enabled: boolean;
    /** 'system' = macOS voices (offline, no tokens); 'custom' = your own TTS service (sends text out). */
    provider: 'system' | 'custom';
    /** macOS voice name; empty = system default. */
    voice: string;
    /** Words per minute (system voices). */
    rate: number;
    /** A user-configured text-to-speech service for a custom/cloned voice. API key is stored separately, encrypted. */
    custom: {
      /** OpenAI: .../v1/audio/speech. ElevenLabs: .../v1/text-to-speech/{voiceId}. */
      endpoint: string;
      /** Request/response shape. */
      format: 'openai' | 'elevenlabs';
      /** Model id (OpenAI-style services). */
      model: string;
      /** Voice id or name. */
      voiceId: string;
    };
  };
  /** Global shortcut for the Quick Ask HUD (Electron accelerator). Empty = disabled. */
  quickAskShortcut: string;
  /** macOS notifications when FRIDAY is in the background. */
  notifications: boolean;
}

export interface SyncSettings {
  /** Keep Claude Code history (~/.claude) in sync automatically. */
  claudeCode: { enabled: boolean; dir: string; intervalMinutes: number; autoPropose: boolean };
  /** Watch a folder (e.g. Downloads) and import new claude.ai export zips as they arrive. */
  claudeAi: { enabled: boolean; watchDir: string };
}

export interface SyncRun {
  source: 'claude.ai' | 'claude-code';
  trigger: 'auto' | 'manual';
  at: ISODate;
  imported: number;
  updated: number;
  docs: number;
  /** For claude.ai: the export file that was imported. */
  file: string | null;
  error: string | null;
}

/** Where clicking a notification takes you. */
export interface NotifyLink {
  route: 'chat' | 'shortcuts' | 'challenges' | 'routines' | 'tasks' | 'memory' | 'dashboard' | 'daily' | 'workday';
  id?: string;
}

export interface ClaudeLimitWindow {
  /** Share of the window used, 0–100 (can exceed 100 when usage runs past a cap). */
  usedPercent: number;
  resetsAt: ISODate | null;
  status: 'allowed' | 'allowed_warning' | 'rejected' | null;
}

/** Claude subscription usage windows, as reported by Claude Code (no absolute token counts exist). */
export interface ClaudeLimits {
  observedAt: ISODate;
  /** Whether requests are currently allowed. */
  status: 'allowed' | 'allowed_warning' | 'rejected';
  /** The window currently limiting you (e.g. five_hour). */
  limitingWindow: string | null;
  session: ClaudeLimitWindow | null;
  weekly: ClaudeLimitWindow | null;
  /** Extra per-model weekly windows when the account has them (e.g. seven_day_opus). */
  other: Array<{ name: string } & ClaudeLimitWindow>;
  extraUsage: 'enabled' | 'disabled' | 'unknown';
}

export type ClaudeJobKind = 'chat' | 'quick_ask' | 'routine' | 'memory' | 'limits_check';

/** Something FRIDAY is currently asking Claude to do. */
export interface ClaudeJob {
  id: string;
  kind: ClaudeJobKind;
  title: string;
  detail: string | null;
  conversationId: string | null;
  startedAt: ISODate;
}

/** Background work inside a Claude Code session: a background shell command or a subagent. */
export interface ClaudeBackgroundTask {
  /** tool_use id that launched it. */
  id: string;
  /** Claude Code's task id (shown in its notifications), when known. */
  taskId: string | null;
  kind: 'shell' | 'agent' | 'other';
  title: string;
  /** Subagent type, or the tool name for other background tools. */
  detail: string | null;
  status: 'running' | 'completed' | 'failed' | 'killed' | 'stopped';
  startedAt: ISODate;
  endedAt: ISODate | null;
  summary: string | null;
  /** When the task last wrote output (running shell tasks; from the output file's mtime). */
  lastOutputAt: ISODate | null;
  outputBytes: number | null;
}

/** A Claude Code session running elsewhere on this Mac (Terminal, VS Code, …). */
export interface ClaudeSession {
  pid: number;
  sessionId: string | null;
  /** Claude Code's name for the session, when it has one. */
  name: string | null;
  host: string;
  project: string | null;
  cwd: string | null;
  state: 'working' | 'idle';
  /** 'claude' = reported by Claude Code itself (busy/idle); 'cpu' = estimated from CPU use. */
  stateSource: 'claude' | 'cpu';
  cpuPercent: number;
  runningSeconds: number;
  /** Processes the session has running right now (commands, servers, …). */
  childProcesses: number;
  /** Background shells and subagents: all running ones plus those finished in the last 15 minutes. */
  tasks: ClaudeBackgroundTask[];
}

export interface ClaudeActivity {
  jobs: ClaudeJob[];
  sessions: ClaudeSession[];
  limits: ClaudeLimits | null;
}

export interface SyncStatus {
  running: boolean;
  claudeCode: { enabled: boolean; dir: string | null; lastRunAt: ISODate | null; nextRunAt: ISODate | null; trackedSessions: number };
  claudeAi: { enabled: boolean; watchDir: string | null; lastImportAt: ISODate | null; lastFile: string | null };
  history: SyncRun[];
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
  experience: ExperienceSettings;
  sync: SyncSettings;
  knowledge: KnowledgeSettings;
  connectors: ConnectorSettings;
  workday: import('./workday').WorkdaySettings;
}

export interface ConnectorSettings {
  /** Connector ids the user turned on (see ConnectorServer.id). */
  enabled: string[];
}

export interface KnowledgeSettings {
  /** Build and use the knowledge graph. */
  enabled: boolean;
  /** Ask the model to extract knowledge from finished engineering/tool-heavy tasks (uses tokens). */
  autoExtract: boolean;
  /** Low-confidence, never-reused records older than this are archived (decisions never are). */
  retentionDays: number;
  /** Add relevant knowledge to Engineering Mode prompts and agents. */
  engineeringContext: boolean;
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
  /** The chip's accent as a colour (#rrggbb), custom colours included. */
  accentColor: string | null;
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
  /** 'claude.ai' | 'claude-code' for imported history; absent for FRIDAY's own conversations. */
  source?: string | null;
  /** Model chosen for this conversation as "<provider>:<model>"; null = Settings default. */
  model?: string | null;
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
  /** Skills the user picked for this message (user messages only). */
  skills?: Array<{ id: string; name: string }>;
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
  | { type: 'conversation_updated'; conversation: Conversation }
  | { type: 'reminder'; schedule: Schedule; missed: boolean }
  | { type: 'voice'; speaking: boolean }
  | { type: 'speak_audio'; audio: string; mime: string }
  | { type: 'sync_completed'; run: SyncRun }
  | { type: 'claude_jobs'; jobs: ClaudeJob[] }
  | { type: 'challenge_updated'; challenge: import('./challenges').Challenge }
  | { type: 'challenge_deleted'; id: string }
  | { type: 'challenge_celebrate'; kind: 'perfect_day'; count: number }
  | { type: 'daily_report'; report: import('./daily').DailyReport }
  | { type: 'engineering_updated'; session: import('./engineering').EngineeringSession }
  | { type: 'workday_updated' }
  | { type: 'shortcut_run'; run: import('./shortcuts').ShortcutRun }
  | { type: 'claude_limits'; limits: ClaudeLimits }
  | { type: 'import_progress'; done: number; total: number; proposed: number; failed: number; current: string | null; finished: boolean }
  | { type: 'ui_command'; command: 'open_conversation' | 'open_palette' | 'navigate'; conversationId?: string; route?: string; link?: NotifyLink };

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

/** A command the user chose to "Always allow" from an approval card. */
export interface CommandRule {
  id: string;
  /** Program name, e.g. "php". */
  program: string;
  /** Leading arguments that must match (or the whole argument list when `exact`). */
  args: string[];
  exact: boolean;
  /** Only applies to commands run in this folder or below. */
  folder: string;
  createdAt: ISODate;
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
export type ActivityCategory = 'provider' | 'tool' | 'file' | 'permission' | 'project' | 'memory' | 'task' | 'system' | 'approval' | 'backup' | 'integration';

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

export interface SystemVitals {
  cpuPercent: number;
  memory: { usedBytes: number; totalBytes: number };
  disk: { freeBytes: number; totalBytes: number } | null;
  battery: { percent: number; charging: boolean } | null;
  loadAverage: number;
  uptimeSeconds: number;
  host: string;
  sampledAt: ISODate;
}

export type BriefingTone = 'ok' | 'info' | 'attention' | 'alert';

export interface BriefingItem {
  id: string;
  tone: BriefingTone;
  title: string;
  detail?: string;
  /** Where clicking the item should take the user. */
  link?: { route: 'tasks' | 'projects' | 'memory' | 'usage' | 'routines' | 'settings' | 'chat' | 'challenges' | 'knowledge' | 'workday'; id?: string };
}

export interface Briefing {
  greeting: string;
  summary: string;
  items: BriefingItem[];
  generatedAt: ISODate;
}

export type ScheduleRepeat = 'none' | 'hourly' | 'daily' | 'weekdays' | 'weekly';

export interface Schedule {
  id: string;
  kind: 'reminder' | 'prompt';
  title: string;
  /** For 'prompt' schedules: the request FRIDAY runs. */
  prompt: string;
  nextRunAt: ISODate;
  repeat: ScheduleRepeat;
  enabled: boolean;
  lastRunAt: ISODate | null;
  lastStatus: string | null;
  createdAt: ISODate;
}

export interface ImportPreview {
  source: 'claude.ai' | 'claude-code';
  conversations: number;
  messages: number;
  alreadyImported: number;
  docs: number;
  docTitles: string[];
  firstDate: ISODate | null;
  lastDate: ISODate | null;
  warnings: string[];
  /** Rough average input tokens per conversation when distilling. */
  estimatedDistillTokensPerConversation: number;
}

export interface ImportResult {
  importedConversations: number;
  duplicateConversations: number;
  /** Already-imported conversations that had new messages. */
  updatedConversations: number;
  docsWritten: number;
  warnings: string[];
  pendingDistill: number;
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

