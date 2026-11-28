// Engineering Mode: sessions, stages, agents, findings and checkpoints (shared by main and UI).
import type { Approval, FileChange, Task, ToolExecution } from './types';

/** The pipeline every Engineering Mode task moves through. */
export const ENGINEERING_STAGES = [
  'understand',
  'inspect',
  'identify',
  'workflow',
  'plan',
  'approval',
  'implement',
  'test',
  'review',
  'verify',
  'report',
  'reflect',
] as const;
export type EngineeringStage = (typeof ENGINEERING_STAGES)[number];

export const STAGE_LABELS: Record<EngineeringStage, string> = {
  understand: 'Understand',
  inspect: 'Inspect',
  identify: 'Identify files',
  workflow: 'Workflow',
  plan: 'Plan',
  approval: 'Approvals',
  implement: 'Implement',
  test: 'Test',
  review: 'Review',
  verify: 'Verify',
  report: 'Report',
  reflect: 'Reflect',
};

export const ENGINEERING_WORKFLOWS = [
  'feature',
  'bug-fix',
  'architecture',
  'refactor',
  'code-review',
  'test-generation',
  'performance',
  'security-audit',
  'platform-parity',
  'documentation',
] as const;
export type EngineeringWorkflow = (typeof ENGINEERING_WORKFLOWS)[number];

export const WORKFLOW_LABELS: Record<EngineeringWorkflow, string> = {
  feature: 'Feature',
  'bug-fix': 'Bug fix',
  architecture: 'Architecture',
  refactor: 'Refactor',
  'code-review': 'Code review',
  'test-generation': 'Test generation',
  performance: 'Performance',
  'security-audit': 'Security audit',
  'platform-parity': 'Platform parity',
  documentation: 'Documentation',
};

export const AGENT_ROLES = ['architect', 'developer', 'reviewer', 'tester', 'security'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export type EngineeringStatus = 'active' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export type AgentStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export type FindingSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface StageEntry {
  stage: EngineeringStage;
  note: string | null;
  at: string;
}

export interface EngineeringFinding {
  id: string;
  source: AgentRole | 'orchestrator';
  severity: FindingSeverity;
  title: string;
  file: string | null;
  line: number | null;
  detail: string;
}

export interface EngineeringAgent {
  id: string;
  role: AgentRole;
  brief: string;
  /** Files this agent may write (developers only). */
  files: string[];
  status: AgentStatus;
  /** The agent's final reply (its report to the orchestrator). */
  summary: string | null;
  error: string | null;
  /** Agents started in the same delegate_agents call share a batch. */
  batch: string;
  /** Whether that batch actually ran in parallel. */
  parallel: boolean;
  toolCalls: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface FileSnapshot {
  path: string;
  /** False: the file did not exist before the session (rollback removes it to FRIDAY's trash). */
  existed: boolean;
  /** Saved copy of the original (null for directories or files too large to keep). */
  snapshotFile: string | null;
  note: string | null;
  at: string;
  restoredAt: string | null;
}

export interface EngineeringSession {
  id: string;
  /** The current task; earlier tasks of a resumed session are in taskIds. */
  taskId: string;
  taskIds: string[];
  conversationId: string | null;
  projectId: string | null;
  title: string;
  workflow: EngineeringWorkflow | null;
  stage: EngineeringStage;
  status: EngineeringStatus;
  stages: StageEntry[];
  agents: EngineeringAgent[];
  findings: EngineeringFinding[];
  snapshots: FileSnapshot[];
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

/** A test/build/lint/typecheck command derived from the recorded tool executions. */
export interface VerificationEntry {
  executionId: string;
  kind: 'test' | 'build' | 'lint' | 'typecheck' | 'audit' | 'other';
  command: string;
  exitCode: number | null;
  /** verified = ran and exited 0; failed = ran and exited non-zero; not_run = denied/cancelled/errored. */
  status: 'verified' | 'failed' | 'not_run';
  durationMs: number | null;
  at: string;
}

export interface EngineeringDetail {
  session: EngineeringSession;
  tasks: Task[];
  tools: ToolExecution[];
  fileChanges: FileChange[];
  approvals: Approval[];
  verification: VerificationEntry[];
}

export interface RollbackResult {
  restored: string[];
  removed: Array<{ path: string; trashedTo: string }>;
  skipped: Array<{ path: string; reason: string }>;
}

// ---------------------------------------------------------------- the chip's own command names

/** Command prefix for the loaded chip: FRIDAY → "friday", JARVIS → "jarvis", "Mark II" → "mark-ii". */
export const commandPrefix = (chipName: string): string =>
  chipName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'friday';

/** The built-in engineering skills keep their ids (friday-*); users see and type the chip's name. */
export const ENGINEERING_ID_PREFIX = 'friday-';

const TITLE_RE = /\bFRIDAY (Engineering Principles|Engineering Mode|Architect|Investigate|Swarm|Review|Verify|Refactor|Security|Blast Radius|Why|Reflect|Platform Parity)\b/g;

/** Engineering text in the loaded chip's words: "/friday-mode" → "/jarvis-mode", "FRIDAY Review" → "JARVIS Review". */
export function personalizeEngineering(text: string, chipName: string): string {
  const prefix = commandPrefix(chipName);
  if (prefix === 'friday' && chipName.toUpperCase() === 'FRIDAY') return text;
  return text.replace(/\/friday-(?=[a-z*])/g, `/${prefix}-`).replace(TITLE_RE, `${chipName.toUpperCase()} $1`);
}

/** A skill's name as the user sees it (engineering skills carry the chip's name). */
export const skillDisplayName = (id: string, name: string, chipName: string): string =>
  id.startsWith(ENGINEERING_ID_PREFIX) ? personalizeEngineering(name, chipName) : name;

/** The command a user types for a skill: /jarvis-review for friday-review when JARVIS is loaded. */
export const skillCommand = (id: string, chipName: string): string =>
  id.startsWith(ENGINEERING_ID_PREFIX) ? `/${commandPrefix(chipName)}-${id.slice(ENGINEERING_ID_PREFIX.length)}` : `/${id}`;

/** Map a typed command id to the skill id: jarvis-review → friday-review (when JARVIS is loaded). */
export function skillIdForCommand(typed: string, chipName: string): string {
  const prefix = commandPrefix(chipName);
  return prefix !== 'friday' && typed.startsWith(`${prefix}-`) ? `${ENGINEERING_ID_PREFIX}${typed.slice(prefix.length + 1)}` : typed;
}
