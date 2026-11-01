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
import type { ParityService } from '../parity/parityService';
import type { ToolchainService } from '../projects/toolchains';

export interface ToolServices {
  paths: DataPaths;
  pathGuard: PathGuard;
  tasks: TaskRepo;
  conversations: ConversationRepo;
  memory: MemoryService;
  projects: ProjectService;
  skills: SkillService;
  parity: ParityService;
  toolchains: ToolchainService;
  logger: Logger;
  settings: () => Settings;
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
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTool = ToolDefinition<any, any>;

export function defineTool<I, O>(def: ToolDefinition<I, O>): ToolDefinition<I, O> {
  return def;
}

export type ApprovalRequester = (req: Omit<Approval, 'id' | 'status' | 'createdAt' | 'resolvedAt'>, signal: AbortSignal) => Promise<boolean>;
