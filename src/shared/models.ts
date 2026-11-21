/** Model choices for a conversation. Shared by the main process and the UI. */

export type ProviderId = 'anthropic' | 'claude-code';

export interface ChatModelOption {
  id: string;
  label: string;
  description: string;
}

export interface ChatModels {
  provider: ProviderId;
  /** The model used when a conversation has no choice of its own (from Settings → AI). */
  defaultId: string;
  defaultLabel: string;
  options: ChatModelOption[];
  /** 'account' = listed live from your API account; 'builtin' = FRIDAY's known list. */
  source: 'account' | 'builtin';
}

/** Claude Code aliases always resolve to the newest model of each family available to your plan. */
export const CLAUDE_CODE_CHOICES: ChatModelOption[] = [
  { id: 'opus', label: 'Opus', description: 'Most capable · complex coding and deep reasoning' },
  { id: 'sonnet', label: 'Sonnet', description: 'Fast and smart · everyday work' },
  { id: 'haiku', label: 'Haiku', description: 'Fastest · quick questions, uses the least of your plan' },
];

/** Known API models, used when the account's model list can't be fetched. */
export const API_FALLBACK_MODELS: ChatModelOption[] = [
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    description: 'Most capable · complex coding and deep reasoning',
  },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', description: 'Fast and smart · everyday work' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', description: 'Fastest and lowest cost' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', description: '' },
];

export function describeModel(id: string): string {
  if (/opus/i.test(id)) return 'Most capable · complex coding and deep reasoning';
  if (/sonnet/i.test(id)) return 'Fast and smart · everyday work';
  if (/haiku/i.test(id)) return 'Fastest and lowest cost';
  return '';
}

/** Stored per conversation as "<provider>:<model>" so a choice never leaks across providers. */
export const encodeModelChoice = (provider: ProviderId, model: string): string => `${provider}:${model}`;

/** The conversation's model for the active provider, or null to use the default. */
export function modelForProvider(choice: string | null | undefined, provider: ProviderId): string | null {
  if (!choice) return null;
  const i = choice.indexOf(':');
  if (i <= 0 || choice.slice(0, i) !== provider) return null;
  return choice.slice(i + 1) || null;
}

export const CLAUDE_MODEL_ID = /^claude-[a-z0-9][a-z0-9.-]{1,80}$/;
