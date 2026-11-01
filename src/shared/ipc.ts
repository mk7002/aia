// IPC contract between renderer (via preload) and main process.
// Every channel is listed here; the preload exposes only these.
import type {
  ActivityLog,
  ActivityQuery,
  AgentEvent,
  AppInfo,
  Approval,
  AutoBackupStatus,
  DataFolderInfo,
  BackupValidation,
  BrainFile,
  ChipInfo,
  Conversation,
  DashboardData,
  DeepPartial,
  KnowledgeHit,
  MemoryEntry,
  MemoryKind,
  MemorySaveResult,
  Message,
  ParityReport,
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
  TokenTotals,
  UsageSummary,
} from './types';

export interface IpcContract {
  'app:info': { req: void; res: AppInfo };
  'app:dashboard': { req: void; res: DashboardData };
  'app:toolchains': { req: void; res: ToolchainInfo[] };
  'app:openPath': { req: { path: string }; res: void };
  'app:selectDirectory': { req: { title?: string }; res: string | null };
  'app:selectFiles': { req: void; res: string[] };
  'app:openExternal': { req: { url: string }; res: void };
  'app:diagnostics': { req: void; res: string };
  'usage:summary': { req: void; res: UsageSummary };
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
  'chat:setProject': { req: { id: string; projectId: string | null }; res: Conversation };
  'chat:deleteConversation': { req: { id: string }; res: void };
  'chat:exportConversation': { req: { id: string; format: 'markdown' | 'json' }; res: { path: string } };
  'chat:send': { req: { conversationId: string; text: string; projectId?: string | null; attachments?: string[] }; res: { runId: string } };
  'chat:retry': { req: { conversationId: string }; res: { runId: string } };
  'chat:stop': { req: { runId?: string }; res: void };
  'chat:searchMessages': { req: { query: string; limit?: number }; res: KnowledgeHit[] };

  'approval:list': { req: { status?: 'pending' }; res: Approval[] };
  'approval:resolve': { req: { id: string; approved: boolean }; res: Approval };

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

  'parity:run': { req: { androidPath: string; iosPath: string }; res: ParityReport };
  'parity:export': { req: { reportId: string; format: 'markdown' | 'json' | 'csv' }; res: { path: string } };
  'parity:list': { req: void; res: Array<Pick<ParityReport, 'id' | 'androidPath' | 'iosPath' | 'createdAt'>> };
  'parity:get': { req: { id: string }; res: ParityReport };
}

export type IpcChannel = keyof IpcContract;
export type IpcRequest<C extends IpcChannel> = IpcContract[C]['req'];
export type IpcResponse<C extends IpcChannel> = IpcContract[C]['res'];

export const IPC_CHANNELS = [
  'app:info', 'app:dashboard', 'app:toolchains', 'app:openPath', 'app:selectDirectory', 'app:selectFiles', 'app:openExternal', 'app:diagnostics', 'usage:summary', 'usage:conversation',
  'settings:get', 'settings:update', 'data:inspectFolder', 'data:relocate',
  'provider:status', 'provider:refreshStatus', 'provider:setApiKey', 'provider:removeApiKey', 'provider:test', 'provider:listModels',
  'chat:listConversations', 'chat:getMessages', 'chat:createConversation', 'chat:renameConversation', 'chat:setProject',
  'chat:deleteConversation', 'chat:exportConversation', 'chat:send', 'chat:retry', 'chat:stop', 'chat:searchMessages',
  'approval:list', 'approval:resolve',
  'tasks:list', 'tasks:get', 'tasks:cancel',
  'memory:list', 'memory:save', 'memory:update', 'memory:delete', 'memory:search', 'memory:listFiles',
  'memory:readFile', 'memory:writeFile', 'memory:consolidate', 'memory:reindex',
  'backup:create', 'backup:validate', 'backup:restore', 'backup:selectArchive', 'backup:autoStatus', 'backup:runAuto',
  'projects:list', 'projects:get', 'projects:add', 'projects:update', 'projects:remove', 'projects:reindex',
  'skills:list', 'skills:get', 'skills:save', 'skills:setEnabled',
  'activity:list', 'activity:export',
  'chips:list', 'chips:create', 'chips:load', 'chips:duplicate', 'chips:rename', 'chips:addExisting', 'chips:import', 'chips:remove',
  'parity:run', 'parity:export', 'parity:list', 'parity:get',
] as const satisfies readonly IpcChannel[];

export const EVENT_CHANNEL = 'friday:event';

export interface FridayApi {
  invoke<C extends IpcChannel>(channel: C, req: IpcRequest<C>): Promise<Result<IpcResponse<C>>>;
  onEvent(listener: (event: AgentEvent) => void): () => void;
}

// Compile-time guard: every contract channel must be exposed in IPC_CHANNELS.
type MissingChannels = Exclude<IpcChannel, (typeof IPC_CHANNELS)[number]>;
export const IPC_CHANNELS_COMPLETE: [MissingChannels] extends [never] ? true : MissingChannels = true;
