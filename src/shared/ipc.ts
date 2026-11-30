// IPC contract between renderer (via preload) and main process.
// Every channel is listed here; the preload exposes only these.
import type { ChatModels } from './models';
import type { DailyKind, DailyReport, DailySchedule, DailySettings } from './daily';
import type { Shortcut, ShortcutDraft, ShortcutRun } from './shortcuts';
import type { ConnectorStatus } from './connectors';
import type { Briefing as WorkBriefing, ConnectionStatus, EndOfDayReport, WorkItem, WorkItemKind, WorkMeeting, WorkMessage, WorkPriority, WorkSearchAnswer, WorkSource, WorkTask, WorkTaskFlag, WorkTaskReview, WorkTaskStatus } from './workday';
import type { EngineeringDetail, EngineeringSession, RollbackResult } from './engineering';
import type { ConsolidationReport, EntityDetail, EntityType, IndexReport, KgEntity, KnowledgeAnswer, KnowledgeCategory, KnowledgeQuery, KnowledgeStats, ReviewFlag, TimelineBucket } from './knowledge';
import type { Challenge, ChallengeDraft } from './challenges';
import type {
  SyncStatus,
  ClaudeActivity,
  ClaudeLimits,
  ActivityLog,
  ActivityQuery,
  AgentEvent,
  AppInfo,
  Approval,
  CommandRule,
  AutoBackupStatus,
  DataFolderInfo,
  BackupValidation,
  BrainFile,
  ChipInfo,
  ImportPreview,
  ImportResult,
  Conversation,
  DashboardData,
  DeepPartial,
  KnowledgeHit,
  MemoryEntry,
  MemoryKind,
  MemorySaveResult,
  Message,
  Project,
  ProjectDetail,
  ProviderStatus,
  Result,
  Settings,
  SkillDetail,
  SkillSummary,
  Task,
  TaskDetail,
  ToolchainInfo,
  Briefing,
  Schedule,
  ScheduleRepeat,
  SystemVitals,
  TokenTotals,
  UsageSummary,
} from './types';

export interface IpcContract {
  'app:info': { req: void; res: AppInfo };
  'app:dashboard': { req: void; res: DashboardData };
  'app:toolchains': { req: void; res: ToolchainInfo[] };
  'app:openPath': { req: { path: string }; res: void };
  /** `path`: a pasted folder path, confirmed by the user in a native dialog. */
  'app:selectDirectory': { req: { title?: string; path?: string }; res: string | null };
  'app:selectFiles': { req: void; res: string[] };
  'app:openExternal': { req: { url: string }; res: void };
  'app:copy': { req: { text: string }; res: void };
  'app:diagnostics': { req: void; res: string };
  'usage:summary': { req: void; res: UsageSummary };
  'system:vitals': { req: void; res: SystemVitals };
  'briefing:get': { req: void; res: Briefing };
  'voice:speak': { req: { text: string }; res: { spoken: boolean } };
  'voice:stop': { req: void; res: void };
  'voice:voices': { req: void; res: Array<{ name: string; locale: string }> };
  'voice:status': { req: void; res: { hasKey: boolean; systemAvailable: boolean } };
  /** Store (or, with empty, clear) the custom voice service key. Never read back. */
  'voice:setKey': { req: { key: string }; res: void };
  'routines:list': { req: void; res: Schedule[] };
  'routines:create': { req: { kind: 'reminder' | 'prompt'; title: string; prompt?: string; at: string; repeat: ScheduleRepeat }; res: Schedule };
  'routines:setEnabled': { req: { id: string; enabled: boolean }; res: Schedule };
  'routines:delete': { req: { id: string }; res: void };
  'window:quickAsk': { req: { show?: boolean }; res: void };
  'window:showMain': { req: { conversationId?: string }; res: void };
  'banner:click': { req: { id: string }; res: void };
  'banner:close': { req: { id: string }; res: void };
  'usage:conversation': { req: { conversationId: string }; res: TokenTotals };

  'settings:get': { req: void; res: Settings };
  'settings:update': { req: DeepPartial<Settings>; res: Settings };
  'data:inspectFolder': { req: { path: string }; res: DataFolderInfo };
  'data:relocate': { req: { path: string; mode: 'copy' | 'switch' }; res: { newDataDir: string; copied: boolean } };

  'provider:status': { req: void; res: ProviderStatus };
  'provider:refreshStatus': { req: void; res: ProviderStatus };
  'provider:setApiKey': { req: { apiKey: string }; res: ProviderStatus };
  'provider:removeApiKey': { req: void; res: ProviderStatus };
  'provider:test': { req: void; res: ProviderStatus };
  'provider:listModels': { req: void; res: Array<{ id: string; displayName: string }> };

  'chat:listConversations': { req: { limit?: number; offset?: number; search?: string }; res: Conversation[] };
  'chat:getMessages': { req: { conversationId: string }; res: Message[] };
  'chat:createConversation': { req: { title?: string; projectId?: string | null }; res: Conversation };
  'chat:renameConversation': { req: { id: string; title: string }; res: Conversation };
  'chat:suggestTitle': { req: { id: string }; res: { title: string } };
  'chat:setProject': { req: { id: string; projectId: string | null }; res: Conversation };
  'chat:setModel': { req: { id: string; model: string | null }; res: Conversation };
  'chat:models': { req: void; res: ChatModels };
  'chat:deleteConversation': { req: { id: string }; res: void };
  'chat:exportConversation': { req: { id: string; format: 'markdown' | 'json' }; res: { path: string } };
  'chat:send': { req: { conversationId: string; text: string; projectId?: string | null; attachments?: string[]; skillIds?: string[] }; res: { runId: string } };
  'chat:retry': { req: { conversationId: string }; res: { runId: string } };
  'chat:stop': { req: { runId?: string }; res: void };
  'chat:searchMessages': { req: { query: string; limit?: number }; res: KnowledgeHit[] };

  'approval:list': { req: { status?: 'pending' }; res: Approval[] };
  'approval:resolve': { req: { id: string; approved: boolean; always?: boolean }; res: Approval };
  'permissions:rules': { req: { remove?: string }; res: CommandRule[] };

  'tasks:list': { req: { status?: string; limit?: number; offset?: number }; res: Task[] };
  'tasks:get': { req: { id: string }; res: TaskDetail };
  'tasks:cancel': { req: { id: string }; res: void };

  'memory:list': { req: { includeSuperseded?: boolean; search?: string }; res: MemoryEntry[] };
  'memory:save': { req: { content: string; kind: MemoryKind; projectId?: string | null; replaces?: string }; res: MemorySaveResult };
  'memory:update': { req: { id: string; content: string; kind?: MemoryKind }; res: MemoryEntry };
  'memory:delete': { req: { id: string }; res: void };
  'memory:search': { req: { query: string; limit?: number }; res: KnowledgeHit[] };
  'memory:listFiles': { req: void; res: BrainFile[] };
  'memory:readFile': { req: { path: string }; res: { path: string; content: string } };
  'memory:writeFile': { req: { path: string; content: string }; res: BrainFile };
  'memory:consolidate': { req: void; res: { summary: string; taskId: string | null } };
  'memory:reindex': { req: void; res: { indexed: number } };
  'memory:approve': { req: { id: string }; res: MemoryEntry };
  'import:selectSource': { req: { source: 'claude.ai' | 'claude-code' }; res: string | null };
  'import:preview': { req: { source: 'claude.ai' | 'claude-code'; path: string }; res: ImportPreview };
  'import:run': { req: { source: 'claude.ai' | 'claude-code'; path: string; conversations: boolean; knowledge: boolean }; res: ImportResult };
  'import:status': { req: void; res: { pendingDistill: number; running: boolean; imported: number } };
  'import:distill': { req: { limit: number }; res: { started: boolean } };
  'import:cancel': { req: void; res: void };
  'sync:status': { req: void; res: SyncStatus };
  'claude:activity': { req: void; res: ClaudeActivity };
  'challenges:list': { req: { includeArchived?: boolean }; res: Challenge[] };
  'challenges:save': { req: { id?: string; challenge: ChallengeDraft }; res: Challenge };
  'challenges:delete': { req: { id: string }; res: void };
  'challenges:archive': { req: { id: string; archived: boolean }; res: Challenge };
  'challenges:duplicate': { req: { id: string }; res: Challenge };
  'challenges:checkIn': { req: { id: string; day: string; status: 'done' | 'failed' | 'skipped' | null; value?: number | null; note?: string }; res: Challenge };
  'challenges:addValue': { req: { id: string; day: string; amount: number }; res: Challenge };
  'challenges:plan': { req: { goal: string }; res: ChallengeDraft[] };
  'challenges:coach': { req: { id?: string }; res: { conversationId: string } };
  'shortcuts:list': { req: void; res: Shortcut[] };
  'shortcuts:save': { req: { id?: string; shortcut: ShortcutDraft }; res: Shortcut };
  'shortcuts:delete': { req: { id: string }; res: void };
  'shortcuts:trust': { req: { id: string }; res: Shortcut };
  'shortcuts:pin': { req: { id: string; pinned: boolean }; res: Shortcut };
  'shortcuts:move': { req: { id: string; folder: string }; res: Shortcut };
  'shortcuts:folders': { req: void; res: string[] };
  'daily:get': { req: { limit?: number } | void; res: { settings: DailySettings; reports: DailyReport[] } };
  'daily:generate': { req: { kind: DailyKind }; res: DailyReport };
  'daily:settings': { req: { standup?: Partial<DailySchedule>; wrapup?: Partial<DailySchedule> }; res: DailySettings };
  'daily:answer': { req: { id: string; text: string }; res: DailyReport };
  'engineering:list': { req: void; res: EngineeringSession[] };
  /** Connectors found in Claude Code's configuration and on claude.ai (refresh: look again). */
  'connectors:list': { req: { refresh?: boolean }; res: ConnectorStatus[] };
  'connectors:setEnabled': { req: { id: string; enabled: boolean }; res: ConnectorStatus[] };
  'workday:status': { req: void; res: ConnectionStatus };
  /** The token goes to the main process once and is stored encrypted; it is never sent back. */
  'workday:connectSlack': { req: { token: string }; res: ConnectionStatus };
  'workday:disconnectSlack': { req: void; res: ConnectionStatus };
  'workday:setGoogleClient': { req: { clientId: string; clientSecret: string }; res: ConnectionStatus };
  'workday:connectGoogle': { req: void; res: ConnectionStatus };
  'workday:disconnectGoogle': { req: void; res: ConnectionStatus };
  'workday:sync': { req: void; res: ConnectionStatus };
  'workday:briefing': { req: { withSummary?: boolean }; res: WorkBriefing };
  'workday:endOfDay': { req: { withSummary?: boolean }; res: EndOfDayReport };
  'workday:tasks': { req: { status?: WorkTaskStatus[]; review?: WorkTaskReview[]; source?: WorkSource; person?: string; priority?: WorkPriority; since?: string; until?: string }; res: WorkTask[] };
  'workday:updateTask': { req: { id: string; review?: WorkTaskReview; status?: WorkTaskStatus; title?: string; description?: string; deadline?: string | null; priority?: WorkPriority; clearFlag?: WorkTaskFlag }; res: WorkTask };
  'workday:meetings': { req: { since?: string; until?: string }; res: WorkMeeting[] };
  'workday:messages': { req: { since?: string; onlyMine?: boolean }; res: WorkMessage[] };
  'workday:items': { req: { kinds?: WorkItemKind[]; since?: string }; res: WorkItem[] };
  'workday:search': { req: { question: string; withAnswer?: boolean }; res: WorkSearchAnswer };
  /** Generate a reply you could paste into Slack (FRIDAY never sends it). */
  'workday:draftReply': { req: { id: string }; res: { draft: string; channel: string; permalink: string | null } | null };
  /** Open a new chat (Engineering Mode) that works on this task; returns where to go. */
  'workday:toChat': { req: { id: string }; res: { conversationId: string; runId: string } };
  'workday:deleteData': { req: void; res: ConnectionStatus };
  'workday:slackManifest': { req: void; res: string };
  'knowledge:stats': { req: void; res: KnowledgeStats };
  'knowledge:query': { req: KnowledgeQuery; res: KnowledgeAnswer };
  'knowledge:list': { req: { types?: EntityType[]; categories?: KnowledgeCategory[]; projectId?: string | null; since?: string; until?: string; flagged?: ReviewFlag; includeArchived?: boolean; limit?: number; offset?: number }; res: { items: KgEntity[]; total: number } };
  'knowledge:entity': { req: { id: string; limit?: number }; res: EntityDetail };
  'knowledge:timeline': { req: { projectId?: string | null; types?: EntityType[]; since?: string; until?: string; granularity?: 'day' | 'month' }; res: TimelineBucket[] };
  'knowledge:update': { req: { id: string; name?: string; summary?: string; category?: KnowledgeCategory | null; confidence?: number }; res: KgEntity };
  /** Soft delete: kept in history and restorable. */
  'knowledge:delete': { req: { id: string }; res: KgEntity };
  'knowledge:restore': { req: { versionId: string }; res: KgEntity };
  'knowledge:dismiss': { req: { id: string; flag: ReviewFlag }; res: KgEntity };
  /** Save a record to MEMORY.md through the normal memory flow. */
  'knowledge:promote': { req: { id: string }; res: { memoryId: string; status: string } };
  'knowledge:rebuild': { req: void; res: IndexReport };
  'knowledge:consolidate': { req: void; res: ConsolidationReport };
  'knowledge:extract': { req: { taskId?: string; conversationId?: string; force?: boolean }; res: { recorded: number; merged: number; skipped: boolean } };
  'engineering:get': { req: { id: string }; res: EngineeringDetail };
  /** Restore the originals of every file the session changed (the UI confirms first). */
  'engineering:rollback': { req: { id: string }; res: RollbackResult };
  /** Continue an interrupted, failed or stopped session from its checkpoint. */
  'engineering:resume': { req: { id: string }; res: { conversationId: string; runId: string } };
  'engineering:stop': { req: { id: string }; res: void };
  'shortcuts:automations': { req: { paused?: boolean } | void; res: { paused: boolean } };
  'shortcuts:createFolder': { req: { folder: string }; res: string[] };
  'shortcuts:renameFolder': { req: { from: string; to: string }; res: string[] };
  'shortcuts:deleteFolder': { req: { folder: string }; res: string[] };
  'shortcuts:run': { req: { id: string; inputs?: Record<string, string> }; res: ShortcutRun };
  'shortcuts:cancel': { req: { runId: string }; res: void };
  'shortcuts:runs': { req: { shortcutId?: string }; res: ShortcutRun[] };
  'shortcuts:branches': { req: { folder: string }; res: string[] };
  'shortcuts:pickFolder': { req: { defaultPath?: string; path?: string } | void; res: string | null };
  'shortcuts:reveal': { req: { path: string }; res: void };
  'shortcuts:draft': { req: { description: string }; res: ShortcutDraft };
  'claude:checkLimits': { req: void; res: ClaudeLimits };
  'sync:run': { req: { source: 'claude.ai' | 'claude-code' | 'all' }; res: SyncStatus };

  'backup:create': { req: { scope: 'full' | 'memory' }; res: { path: string; bytes: number } };
  'backup:validate': { req: { path: string }; res: BackupValidation };
  'backup:restore': { req: { path: string }; res: { restoredFrom: string; safetyBackup: string } };
  'backup:selectArchive': { req: void; res: string | null };
  'backup:autoStatus': { req: void; res: AutoBackupStatus };
  'backup:runAuto': { req: void; res: AutoBackupStatus };

  'projects:list': { req: void; res: Project[] };
  'projects:get': { req: { id: string }; res: ProjectDetail };
  'projects:add': { req: { path: string; name?: string }; res: Project };
  'projects:update': { req: { id: string; patch: Partial<Pick<Project, 'name' | 'description' | 'buildCommands' | 'testCommands' | 'status' | 'excludes'>> }; res: Project };
  'projects:remove': { req: { id: string }; res: void };
  'projects:reindex': { req: { id: string }; res: Project };

  'skills:list': { req: { search?: string }; res: SkillSummary[] };
  'skills:get': { req: { id: string }; res: SkillDetail };
  'skills:save': { req: { id?: string; body: string }; res: SkillDetail };
  'skills:setEnabled': { req: { id: string; enabled: boolean }; res: SkillSummary };

  'activity:list': { req: ActivityQuery; res: ActivityLog[] };
  'activity:export': { req: ActivityQuery; res: { path: string } };

  'chips:list': { req: void; res: ChipInfo[] };
  'chips:create': { req: { name: string; description?: string; location?: string; copyUserProfile?: boolean; accent?: 'cyan' | 'blue' | 'violet' }; res: ChipInfo };
  'chips:load': { req: { path: string }; res: ChipInfo };
  'chips:duplicate': { req: { path: string; name: string }; res: ChipInfo };
  'chips:rename': { req: { name: string; description?: string }; res: ChipInfo };
  'chips:addExisting': { req: { path: string }; res: ChipInfo };
  'chips:import': { req: { archive: string; name?: string }; res: ChipInfo };
  'chips:remove': { req: { path: string }; res: void };

}

export type IpcChannel = keyof IpcContract;
export type IpcRequest<C extends IpcChannel> = IpcContract[C]['req'];
export type IpcResponse<C extends IpcChannel> = IpcContract[C]['res'];

export const IPC_CHANNELS = [
  'app:info', 'app:dashboard', 'app:toolchains', 'app:openPath', 'app:selectDirectory', 'app:selectFiles', 'app:openExternal', 'app:copy', 'app:diagnostics', 'usage:summary', 'usage:conversation', 'system:vitals', 'briefing:get', 'voice:speak', 'voice:stop', 'voice:voices', 'voice:status', 'voice:setKey',
  'routines:list', 'routines:create', 'routines:setEnabled', 'routines:delete', 'window:quickAsk', 'window:showMain', 'banner:click', 'banner:close',
  'settings:get', 'settings:update', 'data:inspectFolder', 'data:relocate',
  'provider:status', 'provider:refreshStatus', 'provider:setApiKey', 'provider:removeApiKey', 'provider:test', 'provider:listModels',
  'chat:listConversations', 'chat:getMessages', 'chat:createConversation', 'chat:renameConversation', 'chat:suggestTitle', 'chat:setProject', 'chat:setModel', 'chat:models',
  'chat:deleteConversation', 'chat:exportConversation', 'chat:send', 'chat:retry', 'chat:stop', 'chat:searchMessages',
  'approval:list', 'approval:resolve', 'permissions:rules',
  'tasks:list', 'tasks:get', 'tasks:cancel',
  'memory:list', 'memory:save', 'memory:update', 'memory:delete', 'memory:search', 'memory:listFiles',
  'memory:readFile', 'memory:writeFile', 'memory:consolidate', 'memory:reindex', 'memory:approve',
  'import:selectSource', 'import:preview', 'import:run', 'import:status', 'import:distill', 'import:cancel', 'sync:status', 'sync:run', 'claude:activity', 'claude:checkLimits',
  'challenges:list', 'challenges:save', 'challenges:delete', 'challenges:archive', 'challenges:duplicate', 'challenges:checkIn', 'challenges:addValue', 'challenges:plan', 'challenges:coach',
  'shortcuts:list', 'shortcuts:save', 'shortcuts:delete', 'shortcuts:trust', 'shortcuts:pin', 'shortcuts:move', 'shortcuts:folders', 'shortcuts:automations', 'daily:get', 'daily:generate', 'daily:settings', 'daily:answer', 'engineering:list', 'connectors:list', 'connectors:setEnabled', 'workday:status', 'workday:connectSlack', 'workday:disconnectSlack', 'workday:setGoogleClient', 'workday:connectGoogle', 'workday:disconnectGoogle', 'workday:sync', 'workday:briefing', 'workday:endOfDay', 'workday:tasks', 'workday:updateTask', 'workday:meetings', 'workday:messages', 'workday:items', 'workday:search', 'workday:deleteData', 'workday:draftReply', 'workday:toChat', 'workday:slackManifest', 'knowledge:stats', 'knowledge:query', 'knowledge:list', 'knowledge:entity', 'knowledge:timeline', 'knowledge:update', 'knowledge:delete', 'knowledge:restore', 'knowledge:dismiss', 'knowledge:promote', 'knowledge:rebuild', 'knowledge:consolidate', 'knowledge:extract', 'engineering:get', 'engineering:rollback', 'engineering:resume', 'engineering:stop', 'shortcuts:createFolder', 'shortcuts:renameFolder', 'shortcuts:deleteFolder', 'shortcuts:run', 'shortcuts:cancel', 'shortcuts:runs', 'shortcuts:branches', 'shortcuts:pickFolder', 'shortcuts:reveal', 'shortcuts:draft',
  'backup:create', 'backup:validate', 'backup:restore', 'backup:selectArchive', 'backup:autoStatus', 'backup:runAuto',
  'projects:list', 'projects:get', 'projects:add', 'projects:update', 'projects:remove', 'projects:reindex',
  'skills:list', 'skills:get', 'skills:save', 'skills:setEnabled',
  'activity:list', 'activity:export',
  'chips:list', 'chips:create', 'chips:load', 'chips:duplicate', 'chips:rename', 'chips:addExisting', 'chips:import', 'chips:remove',
] as const satisfies readonly IpcChannel[];

export const EVENT_CHANNEL = 'friday:event';

export interface FridayApi {
  invoke<C extends IpcChannel>(channel: C, req: IpcRequest<C>): Promise<Result<IpcResponse<C>>>;
  onEvent(listener: (event: AgentEvent) => void): () => void;
}

// Compile-time guard: every contract channel must be exposed in IPC_CHANNELS.
type MissingChannels = Exclude<IpcChannel, (typeof IPC_CHANNELS)[number]>;
export const IPC_CHANNELS_COMPLETE: [MissingChannels] extends [never] ? true : MissingChannels = true;
