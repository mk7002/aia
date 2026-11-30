import { promises as fs } from 'node:fs';
import { z } from 'zod';
import type { DeepPartial, Settings } from '@shared/types';
import type { DataPaths } from './paths';
import { atomicWrite, exists, safeJsonParse } from './util';
import { FridayError } from './errors';

export const DEFAULT_MODEL = 'claude-opus-5-5';

export const DEFAULT_SETTINGS: Settings = {
  version: 1,
  ai: {
    provider: 'anthropic',
    model: DEFAULT_MODEL,
    claudeCodeModel: '',
    maxOutputTokens: 32000,
    effort: 'high',
    requestTimeoutMs: 600_000,
    maxRetries: 2,
    refusalFallback: true,
    webResearch: false,
  },
  memory: { autoSave: true, retrievalLimit: 8, retrievalTokenBudget: 3000, historyMessages: 20 },
  workspace: {
    defaultWorkspace: '',
    authorizedDirectories: [],
    excludedNames: [
      'node_modules', '.git', 'build', 'dist', 'out', '.dart_tool', '.gradle', 'Pods', 'DerivedData',
      '.idea', '.vscode', '.next', 'coverage', '.cache', 'vendor', '.build', '.pub-cache', 'target',
    ],
    maxIndexedFiles: 20000,
  },
  permissions: {
    autonomy: 'balanced',
    fileWrite: 'allow',
    terminal: 'allow',
    dependencyInstall: 'ask',
    externalAccess: 'ask',
    gitWrite: 'ask',
  },
  agent: { maxIterations: 40, taskTimeoutMs: 30 * 60_000, commandTimeoutMs: 10 * 60_000, maxToolRetries: 3 },
  appearance: { theme: 'dark', accent: 'cyan', customAccent: '#10b981', fontSize: 'medium', sidebarCollapsed: false, style: 'command' },
  logs: { retentionDays: 30 },
  backup: { autoBackupDir: '', frequency: 'daily', keep: 10 },
  experience: {
    addressAs: '',
    animations: 'full',
    bootSequence: true,
    voice: { enabled: false, provider: 'system', voice: '', rate: 190, custom: { endpoint: '', format: 'openai', model: '', voiceId: '' } },
    quickAskShortcut: 'Alt+Space',
    notifications: true,
  },
  sync: {
    claudeCode: { enabled: false, dir: '', intervalMinutes: 15, autoPropose: false },
    claudeAi: { enabled: false, watchDir: '' },
  },
  knowledge: { enabled: true, autoExtract: false, retentionDays: 365, engineeringContext: true },
  connectors: { enabled: [] },
  workday: {
    lookbackDays: 7,
    syncMinutes: 15,
    autoExtract: true,
    googleClientId: '',
    notify: { newTasks: true, deadlines: true, overdue: true, unanswered: true, changes: true, followups: true },
    quietHours: { enabled: true, start: '21:00', end: '08:00' },
  },
};

const permissionMode = z.enum(['allow', 'ask', 'deny']);

export const SettingsSchema = z.object({
  version: z.literal(1),
  ai: z.object({
    provider: z.enum(['anthropic', 'claude-code']),
    model: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9._:@/-]+$/, 'Invalid model identifier'),
    claudeCodeModel: z.string().trim().max(200).regex(/^[A-Za-z0-9._:@/[\]-]*$/, 'Invalid model identifier'),
    maxOutputTokens: z.number().int().min(256).max(128_000),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
    requestTimeoutMs: z.number().int().min(10_000).max(3_600_000),
    maxRetries: z.number().int().min(0).max(5),
    refusalFallback: z.boolean(),
    webResearch: z.boolean(),
  }),
  memory: z.object({
    autoSave: z.boolean(),
    retrievalLimit: z.number().int().min(0).max(50),
    retrievalTokenBudget: z.number().int().min(0).max(50_000),
    historyMessages: z.number().int().min(2).max(200),
  }),
  workspace: z.object({
    defaultWorkspace: z.string().max(1024),
    authorizedDirectories: z.array(z.string().min(1).max(1024)).max(100),
    excludedNames: z.array(z.string().min(1).max(200)).max(500),
    maxIndexedFiles: z.number().int().min(100).max(500_000),
  }),
  permissions: z.object({
    autonomy: z.enum(['cautious', 'balanced', 'autonomous']),
    fileWrite: permissionMode,
    terminal: permissionMode,
    dependencyInstall: permissionMode,
    externalAccess: permissionMode,
    gitWrite: permissionMode,
  }),
  agent: z.object({
    maxIterations: z.number().int().min(1).max(200),
    taskTimeoutMs: z.number().int().min(10_000).max(24 * 3_600_000),
    commandTimeoutMs: z.number().int().min(1_000).max(4 * 3_600_000),
    maxToolRetries: z.number().int().min(0).max(10),
  }),
  appearance: z.object({
    theme: z.enum(['dark', 'light']),
    accent: z.enum(['cyan', 'blue', 'violet', 'custom']),
    customAccent: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Custom accent must be a colour like #10b981'),
    fontSize: z.enum(['small', 'medium', 'large']),
    sidebarCollapsed: z.boolean(),
    style: z.enum(['command', 'classic']),
  }),
  logs: z.object({ retentionDays: z.number().int().min(1).max(3650) }),
  backup: z.object({
    autoBackupDir: z.string().max(1024),
    frequency: z.enum(['off', 'daily', 'weekly']),
    keep: z.number().int().min(1).max(365),
  }),
  experience: z.object({
    addressAs: z.string().trim().max(40),
    animations: z.enum(['full', 'reduced', 'off']),
    bootSequence: z.boolean(),
    voice: z.object({
      enabled: z.boolean(),
      provider: z.enum(['system', 'custom']),
      voice: z.string().max(80).regex(/^[\p{L}\p{N} ()._-]*$/u, 'Invalid voice name'),
      rate: z.number().int().min(90).max(400),
      custom: z.object({
        endpoint: z.string().max(500).regex(/^$|^https:\/\//, 'The endpoint must be an https:// URL'),
        format: z.enum(['openai', 'elevenlabs']),
        model: z.string().max(100),
        voiceId: z.string().max(120),
      }),
    }),
    quickAskShortcut: z.string().max(40).regex(/^([A-Za-z0-9]+(\+[A-Za-z0-9]+)*)?$/, 'Invalid shortcut'),
    notifications: z.boolean(),
  }),
  sync: z.object({
    claudeCode: z.object({ enabled: z.boolean(), dir: z.string().max(1024), intervalMinutes: z.number().int().min(1).max(1440), autoPropose: z.boolean() }),
    claudeAi: z.object({ enabled: z.boolean(), watchDir: z.string().max(1024) }),
  }),
  knowledge: z.object({
    enabled: z.boolean(),
    autoExtract: z.boolean(),
    retentionDays: z.number().int().min(30).max(3650),
    engineeringContext: z.boolean(),
  }),
  connectors: z.object({ enabled: z.array(z.string().min(1).max(600)).max(50) }),
  workday: z.object({
    lookbackDays: z.number().int().min(1).max(60),
    syncMinutes: z.number().int().min(5).max(1440),
    autoExtract: z.boolean(),
    googleClientId: z.string().max(300).regex(/^$|^[\w.-]+\.apps\.googleusercontent\.com$/, 'That is not a Google OAuth client ID'),
    notify: z.object({ newTasks: z.boolean(), deadlines: z.boolean(), overdue: z.boolean(), unanswered: z.boolean(), changes: z.boolean(), followups: z.boolean() }),
    quietHours: z.object({ enabled: z.boolean(), start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/) }),
  }),
});

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch === undefined ? base : (patch as T));
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

type Listener = (settings: Settings) => void;

/**
 * Settings persisted as three files:
 *   providers.json   — AI provider config (never contains credentials)
 *   permissions.json — autonomy and approval policy
 *   settings.json    — everything else
 * Invalid files are preserved as *.invalid-<timestamp> and replaced with defaults.
 */
export class SettingsService {
  private current: Settings = structuredClone(DEFAULT_SETTINGS);
  private listeners = new Set<Listener>();
  readonly warnings: string[] = [];

  constructor(private readonly paths: DataPaths) {}

  get(): Settings {
    return structuredClone(this.current);
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async load(): Promise<Settings> {
    const general = await this.readJson(this.paths.settingsFile);
    const providers = await this.readJson(this.paths.providersFile);
    const permissions = await this.readJson(this.paths.permissionsFile);
    let merged: unknown = structuredClone(DEFAULT_SETTINGS);
    if (general) merged = deepMerge(merged, { ...general, ai: undefined, permissions: undefined });
    if (providers) merged = deepMerge(merged, { ai: providers });
    if (permissions) merged = deepMerge(merged, { permissions });
    const parsed = SettingsSchema.safeParse(merged);
    if (parsed.success) {
      this.current = parsed.data;
    } else {
      this.warnings.push(`Settings contained invalid values and were reset to defaults: ${parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join('; ')}`);
      this.current = structuredClone(DEFAULT_SETTINGS);
    }
    await this.persist();
    return this.get();
  }

  async update(patch: DeepPartial<Settings>): Promise<Settings> {
    const merged = deepMerge(this.current, patch);
    const parsed = SettingsSchema.safeParse(merged);
    if (!parsed.success) {
      throw new FridayError('validation', 'Invalid settings', {
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n'),
      });
    }
    this.current = parsed.data;
    await this.persist();
    for (const l of this.listeners) l(this.get());
    return this.get();
  }

  private async persist(): Promise<void> {
    const { ai, permissions, ...general } = this.current;
    await atomicWrite(this.paths.settingsFile, JSON.stringify(general, null, 2) + '\n');
    await atomicWrite(this.paths.providersFile, JSON.stringify(ai, null, 2) + '\n');
    await atomicWrite(this.paths.permissionsFile, JSON.stringify(permissions, null, 2) + '\n');
  }

  private async readJson(file: string): Promise<Record<string, unknown> | null> {
    if (!(await exists(file))) return null;
    const text = await fs.readFile(file, 'utf8');
    const parsed = safeJsonParse<unknown>(text);
    if (parsed.ok && isPlainObject(parsed.value)) return parsed.value;
    const backup = `${file}.invalid-${Date.now()}`;
    await fs.copyFile(file, backup);
    this.warnings.push(`${file} was not valid JSON; preserved as ${backup} and replaced with defaults.`);
    return null;
  }
}
