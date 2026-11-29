import type { PermissionMode, PermissionSettings, RiskLevel } from '@shared/types';

export type PermissionCategory =
  | 'fs.read'
  | 'fs.write'
  | 'terminal'
  | 'deps'
  | 'network'
  | 'git.write'
  | 'memory.read'
  | 'memory.write'
  | 'memory.core'
  | 'agent'
  /** Tools of an external service connected through MCP (Jira, …). */
  | 'connector';

export type Decision = { action: 'allow' | 'ask' | 'deny'; reason: string; mandatory: boolean };

export interface DecisionInput {
  category: PermissionCategory;
  risk: RiskLevel;
  sensitive?: boolean;
  /** Writes that would overwrite or delete pre-existing user content. */
  overwritesExisting?: boolean;
  /** Tool-specific reason to ask even when policy would allow (e.g. automatic memory disabled). */
  requireApproval?: string;
}

/**
 * The permission engine. Model-generated plans never reach this code as authority:
 * decisions depend only on the tool's declared category, the assessed risk, and
 * the user's settings. Mandatory boundaries cannot be relaxed by any setting.
 */
export function decide(input: DecisionInput, settings: PermissionSettings): Decision {
  const { category, risk } = input;

  // ---- Mandatory boundaries (not configurable)
  if (risk === 'prohibited') return { action: 'deny', reason: 'Prohibited operation', mandatory: true };
  // Connectors (Jira, …): reading from one the user enabled is allowed and logged; any change in the
  // external service always asks (mandatory, so it can never be "always allowed").
  if (category === 'connector') {
    if (risk === 'read') return { action: 'allow', reason: 'Read-only connector tool', mandatory: false };
    return { action: 'ask', reason: risk === 'destructive' ? 'Deleting data in an external service always requires approval' : 'Changes in an external service always require approval', mandatory: true };
  }
  if (risk === 'destructive') return { action: 'ask', reason: 'Destructive operation requires approval', mandatory: true };
  if (risk === 'external') return { action: 'ask', reason: 'Publishing or uploading requires approval', mandatory: true };
  if (category === 'memory.core') return { action: 'ask', reason: "Changes to FRIDAY's core instructions require approval", mandatory: true };
  if (input.sensitive) return { action: 'ask', reason: 'Access to a sensitive file requires approval', mandatory: true };
  if (input.overwritesExisting) return { action: 'ask', reason: 'Overwriting existing content requires approval', mandatory: true };

  // ---- Read access within authorized directories is always allowed
  if (category === 'fs.read' || category === 'memory.read' || category === 'agent') return { action: 'allow', reason: 'Read-only', mandatory: false };

  // ---- Configurable categories
  const mode = modeFor(category, settings);
  if (mode === 'deny') return { action: 'deny', reason: `Disabled in Settings → Permissions (${category})`, mandatory: false };
  // Dependency installs and network access are high-risk by nature; an explicit "allow" opts in.
  const optedIn = (category === 'deps' || category === 'network') && mode === 'allow' && settings.autonomy !== 'cautious';
  if (risk === 'high' && !optedIn) return { action: 'ask', reason: 'Elevated-risk command requires approval', mandatory: category !== 'deps' && category !== 'network' };
  if (input.requireApproval) return { action: 'ask', reason: input.requireApproval, mandatory: false };
  if (mode === 'ask') return { action: 'ask', reason: `Settings require approval for ${label(category)}`, mandatory: false };

  switch (settings.autonomy) {
    case 'cautious':
      return { action: 'ask', reason: 'Cautious autonomy: approval required for any change or command', mandatory: false };
    case 'balanced':
    case 'autonomous':
      return { action: 'allow', reason: `${settings.autonomy} autonomy allows ${label(category)}`, mandatory: false };
  }
}

function modeFor(category: PermissionCategory, s: PermissionSettings): PermissionMode {
  switch (category) {
    case 'fs.write':
      return s.fileWrite;
    case 'terminal':
      return s.terminal;
    case 'deps':
      return s.dependencyInstall;
    case 'network':
      return s.externalAccess;
    case 'git.write':
      return s.gitWrite;
    case 'memory.write':
      return 'allow';
    default:
      return 'ask';
  }
}

function label(category: PermissionCategory): string {
  return (
    {
      'fs.read': 'file reads',
      'fs.write': 'file changes',
      terminal: 'commands',
      deps: 'dependency installation',
      network: 'network access',
      'git.write': 'git changes',
      'memory.read': 'memory reads',
      'memory.write': 'memory updates',
      'memory.core': 'core instruction changes',
      agent: 'planning',
      connector: 'connector actions',
    } as const
  )[category];
}
