import type { z } from 'zod';
import type { Approval, RiskLevel, Settings } from '@shared/types';
import type { PermissionCategory } from '../security/permissions';
import type { PathGuard } from '../security/pathGuard';
import type { Logger } from '../core/logger';
import type { DataPaths } from '../core/paths';
import type { ConversationRepo, TaskRepo } from '../db/repos';
import type { MemoryService } from '../brain/memoryService';
import type { ProjectService } from '../projects/projectService';
import type { SkillService } from '../skills/skillService';
import type { ToolchainService } from '../projects/toolchains';
import type { SchedulerService } from '../jarvis/scheduler';

export interface ToolServices {
  paths: DataPaths;
  pathGuard: PathGuard;
  tasks: TaskRepo;
  conversations: ConversationRepo;
  memory: MemoryService;
  projects: ProjectService;
  skills: SkillService;
  toolchains: ToolchainService;
  scheduler: SchedulerService;
  logger: Logger;
  settings: () => Settings;
  /** Shortcuts (created after the engine, so resolved lazily). */
  shortcuts?: () => import('../shortcuts/shortcutService').ShortcutService;
  challenges?: () => import('../challenges/challengeService').ChallengeService;
  daily?: () => import('../daily/dailyService').DailyService;
  /** The loaded chip's name (FRIDAY, JARVIS, …). */
  assistantName?: () => string;
  /** MCP connectors (created after the engine, so resolved lazily). */
  connectors?: () => import('../connectors/connectorService').ConnectorService;
  /** Knowledge graph (created after the engine, so resolved lazily). */
  knowledge?: () => import('../knowledge/knowledgeService').KnowledgeService;
  /** Engineering Mode sessions (checkpoints, snapshots, agents). */
  engineering?: () => import('../engineering/engineeringService').EngineeringService;
  /** "Always allow" command rules. */
  commandRules?: import('../security/commandRules').CommandRules;
  /** Rename a conversation and update every window. */
  renameConversation?: (id: string, title: string) => import('@shared/types').Conversation;
}

export interface ToolContext {
  taskId: string | null;
  conversationId: string | null;
  projectId: string | null;
  /** Default working directory (selected project, else workspace). */
  cwd: string;
  signal: AbortSignal;
  services: ToolServices;
  /** Lazily create the task this tool call belongs to (tools that change state need one). */
  ensureTask: () => string;
  /** Emit a progress note for the UI. */
  progress?: (text: string) => void;
  /** Run one specialist agent with the current model backend (only inside an agent run). */
  agents?: { run(req: AgentRunRequest, signal: AbortSignal): Promise<AgentRunResult> };
}

export interface AgentRunRequest {
  role: string;
  system: string;
  prompt: string;
  /** The only tools the agent can see and call. */
  allowedTools: string[];
  /** Checked before write_file / edit_file run; false refuses the write. */
  canWrite?: (absolutePath: string) => Promise<boolean>;
  onToolCall?: (tool: string) => void;
}

export interface AgentRunResult {
  text: string;
  toolCalls: number;
  turns: number;
}

export interface Assessment {
  risk: RiskLevel;
  category?: PermissionCategory;
  reason?: string;
  /** Human-readable description of what will happen, shown on approval cards. */
  summary?: string;
  sensitive?: boolean;
  overwritesExisting?: boolean;
  requireApproval?: string;
  /** Optional preview (e.g. a diff) shown on the approval card. */
  preview?: string;
  /** run_command: the structured command, so an "Always allow" rule can match it. */
  command?: { program: string; args: string[]; cwd: string };
}

export interface ToolOutput<O = unknown> {
  /** Text returned to the model. */
  content: string;
  /** Structured result, validated against the tool's output schema. */
  data?: O;
  isError?: boolean;
  exitCode?: number | null;
  /** Content came from files/web/commands — wrapped as untrusted data for the model. */
  untrusted?: boolean;
  untrustedSource?: string;
}

export interface ToolDefinition<I = unknown, O = unknown> {
  name: string;
  description: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  category: PermissionCategory;
  /** Baseline risk; `assess` may raise it for specific inputs. */
  risk: RiskLevel;
  timeoutMs?: number;
  summarize(input: I): string;
  assess?(input: I, ctx: ToolContext): Promise<Assessment>;
  execute(input: I, ctx: ToolContext): Promise<ToolOutput<O>>;
  /** What gets stored in logs/DB for the input (default: full input, redacted). */
  logInput?(input: I): unknown;
  /** JSON schema shown to the model instead of one derived from `input` (tools discovered at runtime, e.g. connectors). */
  inputJsonSchema?: Record<string, unknown>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDefinition<any, any>;

export function defineTool<I, O>(def: ToolDefinition<I, O>): ToolDefinition<I, O> {
  return def;
}

/** Offered on the approval card as "Always allow …"; `save` runs only if the user picks it. */
export interface RememberOption {
  label: string;
  save: () => void;
}
export type ApprovalRequester = (req: Omit<Approval, 'id' | 'status' | 'createdAt' | 'resolvedAt'>, signal: AbortSignal, remember?: RememberOption) => Promise<boolean>;
