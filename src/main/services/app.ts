import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentEvent, AppInfo, AutoBackupStatus, DashboardData, DataFolderInfo, ProviderStatus, ClaudeLimits, NotifyLink } from '@shared/types';
import { dataPaths, expandHome, type DataPaths } from '../core/paths';
import { Logger } from '../core/logger';
import { SettingsService } from '../core/settings';
import { FridayError } from '../core/errors';
import { registerSecret } from '../core/redact';
import { dirSize, nowIso } from '../core/util';
import { openDatabase, type Db } from '../db/database';
import { ActivityRepo, ConversationRepo, KvRepo, ProjectRepo, TaskRepo, UsageRepo } from '../db/repos';
import { BrainStore } from '../brain/brainStore';
import { MemoryService } from '../brain/memoryService';
import { AnthropicProvider } from '../providers/anthropic';
import type { AIProvider } from '../providers/types';
import { ClaudeCodeProvider } from '../providers/claudeCode/provider';
import { validateAnthropicKeyFormat, type CredentialStore } from '../credentials/credentialStore';
import { PathGuard } from '../security/pathGuard';
import { ToolRegistry } from '../tools/registry';
import { FILE_TOOLS } from '../tools/fileTools';
import { DEV_TOOLS } from '../tools/devTools';
import { AGENT_TOOLS } from '../tools/agentTools';
import { ENGINEERING_TOOLS } from '../tools/engineeringTools';
import { KNOWLEDGE_TOOLS } from '../tools/knowledgeTools';
import type { ToolServices } from '../tools/types';
import { ProjectService } from '../projects/projectService';
import { ToolchainService } from '../projects/toolchains';
import { SkillService } from '../skills/skillService';
import { BackupService } from '../backup/backupService';
import { copyDataDir, inspectDataFolder } from '../backup/dataFolder';
import { ensureChipManifest, toIdentity, type ChipManifest } from '../chips/chip';
import { VitalsService } from '../jarvis/vitals';
import { speechText, VoiceService } from '../jarvis/voice';
import { synthesizeCustom } from '../jarvis/customTts';
import { SchedulerService } from '../jarvis/scheduler';
import { SyncService } from '../importers/syncService';
import { ClaudeMonitor } from '../jarvis/claudeMonitor';
import { ShortcutService, type DesktopHooks } from '../shortcuts/shortcutService';
import { ChallengeService } from '../challenges/challengeService';
import { API_FALLBACK_MODELS, CLAUDE_CODE_CHOICES, describeModel, type ChatModelOption, type ChatModels } from '@shared/models';
import { generateBriefing } from '../jarvis/briefing';
import { ImportService } from '../importers/importService';
import type { Briefing } from '@shared/types';
import { CommandRules } from '../security/commandRules';
import { EngineeringService } from '../engineering/engineeringService';
import { KnowledgeService } from '../knowledge/knowledgeService';
import { ConnectorService } from '../connectors/connectorService';
import { WorkdayService } from '../workday/workdayService';
import { ApprovalService } from '../agent/approvals';
import { ContextBuilder } from '../agent/contextBuilder';
import { AgentEngine } from '../agent/engine';
import { TriggerService, type TriggerDeps } from '../shortcuts/triggerService';
import { DailyService, type DailyDeps } from '../daily/dailyService';
import { renameConversation } from '../chat/conversationTitles';

export interface AppOptions {
  dataDir: string;
  appVersion: string;
  credentials: CredentialStore;
  /** ANTHROPIC_API_KEY from the environment, used only if no key is stored. */
  envApiKey?: string | null;
  emit?: (e: AgentEvent) => void;
  providerFetch?: typeof fetch;
  providerBaseURL?: string;
  /** Override the provider entirely (tests). */
  providerFactory?: (app: FridayApp) => AIProvider;
  /** Assistant name for a folder that has no chip.json yet (new chip, or a pre-chip data folder). */
  chipName?: string;
  /** Show a macOS notification (Electron shell); omitted in tests/headless. */
  notify?: (title: string, body: string, link?: NotifyLink) => void;
  /** Clipboard, open and Finder actions for Shortcuts (provided by the Electron shell). */
  desktop?: DesktopHooks;
  /** Text-to-speech program (tests use a fake); default /usr/bin/say. */
  voiceBinary?: string;
  /** Start the routine scheduler (default true). */
  scheduler?: boolean;
  /** Test hooks for shortcut triggers (clock, process list). */
  triggers?: TriggerDeps;
  /** Test hooks for the standup / wrap-up (clock, ~/.claude). */
  daily?: DailyDeps;
  /** Path to the `claude` executable (tests); normally auto-detected. */
  claudeCodeBinary?: string;
  /** Workday Intelligence dependencies (tests inject fetch and the browser). */
  workday?: import('../workday/workdayService').WorkdayDeps;
  /** Where connectors are discovered from (tests). */
  connectors?: import('../connectors/connectorService').ConnectorDeps;
  fileLogging?: boolean;
  versions?: { electron?: string; node?: string };
}

/**
 * Composition root for FRIDAY's backend. Holds no Electron dependencies so the whole
 * backend can be exercised headlessly in integration tests.
 */
export class FridayApp {
  readonly paths: DataPaths;
  readonly logger: Logger;
  readonly settings: SettingsService;
  readonly startupWarnings: string[] = [];
  readonly pathGuard = new PathGuard();
  readonly toolchains = new ToolchainService();
  vitals!: VitalsService;
  voice!: VoiceService;
  scheduler!: SchedulerService;
  imports!: ImportService;
  sync!: SyncService;
  shortcuts!: ShortcutService;
  challenges!: ChallengeService;
  triggers!: TriggerService;
  daily!: DailyService;
  knowledge!: KnowledgeService;
  connectors!: ConnectorService;
  workday!: WorkdayService;
  /** Identity of the loaded memory chip (this data folder). */
  chip!: ChipManifest;
  db!: Db;
  kv!: KvRepo;
  conversations!: ConversationRepo;
  tasks!: TaskRepo;
  activity!: ActivityRepo;
  projectRepo!: ProjectRepo;
  usage!: UsageRepo;
  store!: BrainStore;
  memory!: MemoryService;
  skills!: SkillService;
  projects!: ProjectService;
  backups!: BackupService;
  approvals!: ApprovalService;
  commandRules!: CommandRules;
  engineering!: EngineeringService;
  registry!: ToolRegistry;
  context!: ContextBuilder;
  engine!: AgentEngine;
  /** Claude API provider (API key). */
  anthropic!: AIProvider;
  /** Claude Code provider (Claude subscription via the local CLI). */
  claudeCode!: ClaudeCodeProvider;
  monitor!: ClaudeMonitor;
  private emitFn: (e: AgentEvent) => void;
  private storageCache: { at: number; value: DashboardData['storage'] } | null = null;

  private constructor(readonly opts: AppOptions) {
    this.paths = dataPaths(opts.dataDir);
    this.logger = new Logger(opts.fileLogging === false ? null : this.paths.logs);
    this.settings = new SettingsService(this.paths);
    this.emitFn = opts.emit ?? (() => undefined);
  }

  static async create(opts: AppOptions): Promise<FridayApp> {
    const app = new FridayApp(opts);
    await app.boot();
    return app;
  }

  setEmitter(emit: (e: AgentEvent) => void): void {
    this.emitFn = emit;
  }

  private emit = (e: AgentEvent): void => {
    this.emitFn(e);
    // Voice: a new request interrupts speech; a finished reply is spoken when voice is on.
    if (e.type === 'phase' && e.phase === 'searching_memory') this.voice?.stop();
    if (e.type === 'message_saved' && e.message.role === 'assistant' && e.message.status === 'complete' && e.message.text) this.speak(e.message.text);
  };

  workspaceDir(): string {
    const custom = this.settings.get().workspace.defaultWorkspace.trim();
    return custom ? path.resolve(expandHome(custom)) : this.paths.workspace;
  }

  private async boot(): Promise<void> {
    if (this.opts.envApiKey) registerSecret(this.opts.envApiKey);
    this.chip = await ensureChipManifest(this.paths.root, this.opts.chipName ?? 'FRIDAY');
    this.vitals = new VitalsService(() => this.paths.root);
    this.voice = new VoiceService((speaking) => this.emit({ type: 'voice', speaking }), this.opts.voiceBinary);
    this.store = new BrainStore(this.paths);
    const init = await this.store.initialize(this.chip.name);
    this.startupWarnings.push(...init.warnings);
    await this.settings.load();
    this.startupWarnings.push(...this.settings.warnings);
    await fs.mkdir(this.workspaceDir(), { recursive: true });
    await this.openDb();
    if (init.created.length) this.logger.info('system', 'brain.initialized', `Created default brain files: ${init.created.join(', ')}`);
    for (const w of this.startupWarnings) this.logger.warn('system', 'startup.warning', w);
    const s = this.settings.get();
    this.activity.prune(s.logs.retentionDays);
    this.logger.pruneFiles(s.logs.retentionDays);
    this.settings.onChange(() => this.refreshRoots());
    this.logger.info('system', 'app.started', `FRIDAY ${this.opts.appVersion} started with memory chip "${this.chip.name}"`, { dataDir: this.paths.root, chipId: this.chip.id });
  }

  /** (Re)open the database and construct every DB-backed service. */
  private async openDb(): Promise<void> {
    const opened = await openDatabase(this.paths.databaseFile);
    this.startupWarnings.push(...opened.warnings);
    this.db = opened.db;
    this.kv = new KvRepo(this.db);
    this.commandRules = new CommandRules(this.kv);
    this.conversations = new ConversationRepo(this.db);
    this.tasks = new TaskRepo(this.db);
    this.activity = new ActivityRepo(this.db);
    this.projectRepo = new ProjectRepo(this.db);
    this.usage = new UsageRepo(this.db);
    this.logger.attach(this.activity);

    const interrupted = this.tasks.markInterrupted();
    if (interrupted) this.logger.warn('task', 'task.interrupted', `${interrupted} task(s) were interrupted by the previous shutdown and marked as such`);

    this.memory = new MemoryService(this.db, this.store, this.logger);
    try {
      await this.memory.sync();
    } catch (err) {
      this.startupWarnings.push(`Memory index could not be rebuilt: ${(err as Error).message}`);
    }
    this.skills = new SkillService(this.db, this.paths.skills, this.logger);
    try {
      await this.skills.installBuiltins();
    } catch (err) {
      this.startupWarnings.push(`Skills could not be loaded: ${(err as Error).message}`);
    }
    this.projects = new ProjectService({
      repo: this.projectRepo,
      conversations: this.conversations,
      tasks: this.tasks,
      store: this.store,
      paths: this.paths,
      logger: this.logger,
      settings: () => this.settings.get(),
      workspaceDir: () => this.workspaceDir(),
      onRootsChanged: () => this.refreshRoots(),
      onKnowledgeChanged: async () => {
        await this.memory.sync();
      },
    });
    this.backups = new BackupService({ paths: this.paths, appVersion: this.opts.appVersion, db: () => this.db });
    this.approvals = new ApprovalService(this.tasks, this.logger, this.emit);
    this.engineering = new EngineeringService(this.db, this.tasks, this.paths, this.pathGuard, this.logger, this.emit);
    this.claudeCode = new ClaudeCodeProvider({ binaryOverride: this.opts.claudeCodeBinary, model: () => this.settings.get().ai.claudeCodeModel });
    this.anthropic = this.opts.providerFactory
      ? this.opts.providerFactory(this)
      : new AnthropicProvider({
          getApiKey: () => this.apiKey(),
          timeoutMs: () => this.settings.get().ai.requestTimeoutMs,
          maxRetries: () => this.settings.get().ai.maxRetries,
          refusalFallback: () => this.settings.get().ai.refusalFallback,
          fetch: this.opts.providerFetch,
          baseURL: this.opts.providerBaseURL,
        });
    this.registry = new ToolRegistry();
    for (const t of [...FILE_TOOLS, ...DEV_TOOLS, ...AGENT_TOOLS, ...ENGINEERING_TOOLS, ...KNOWLEDGE_TOOLS]) this.registry.register(t);
    this.context = new ContextBuilder({
      memory: this.memory,
      projects: this.projects,
      skills: this.skills,
      settings: () => this.settings.get(),
      workspaceDir: () => this.workspaceDir(),
      authorizedRoots: () => this.pathGuard.getRoots(),
      chipName: () => this.chip.name,
      knowledge: () => this.knowledge,
    });
    this.scheduler?.stop();
    this.scheduler = new SchedulerService(this.db, {
      logger: this.logger,
      onReminder: (s, missed) => {
        this.emit({ type: 'reminder', schedule: s, missed });
        this.opts.notify?.(`${missed ? 'Missed reminder' : 'Reminder'} — ${this.chip.name}`, s.title, { route: 'routines' });
      },
      runPrompt: async (s) => {
        const conv = this.conversations.create(`⏰ ${s.title}`);
        this.emit({ type: 'conversation_updated', conversation: conv });
        this.engine.send({ conversationId: conv.id, text: s.prompt });
        this.opts.notify?.(`Routine started — ${this.chip.name}`, s.title, { route: 'routines' });
      },
    });
    this.monitor = new ClaudeMonitor({
      emit: (e) => this.emit(e),
      binary: () => this.claudeCode.binary(),
      load: () => this.kv.get<ClaudeLimits>('claude:limits'),
      save: (l) => this.kv.set('claude:limits', l),
    });
    this.engine = new AgentEngine({
      assistantName: () => this.chip.name,
      monitor: this.monitor,
      provider: () => this.anthropic,
      registry: this.registry,
      context: this.context,
      approvals: this.approvals,
      conversations: this.conversations,
      tasks: this.tasks,
      usage: this.usage,
      services: this.toolServices(),
      logger: this.logger,
      emit: this.emit,
      workspaceDir: () => this.workspaceDir(),
      claudeCode: {
        binary: () => this.claudeCode.binary(),
        cwd: path.join(this.paths.root, 'runtime', 'claude-code'),
        model: () => this.settings.get().ai.claudeCodeModel,
      },
    });
    if (this.opts.scheduler !== false) this.scheduler.start();
    this.imports = new ImportService(this);
    this.shortcuts?.cancelAll();
    this.shortcuts = new ShortcutService(this, this.opts.desktop ?? null);
    this.triggers?.stop();
    this.triggers = new TriggerService(this, this.opts.triggers);
    if (this.opts.scheduler !== false) this.triggers.start();
    this.daily?.stop();
    this.daily = new DailyService(this, this.opts.daily);
    if (this.opts.scheduler !== false) this.daily.start();
    this.knowledge?.stop();
    this.knowledge = new KnowledgeService(this);
    if (this.opts.scheduler !== false) this.knowledge.start();
    await this.connectors?.stop();
    this.connectors = new ConnectorService(this, this.opts.connectors);
    if (this.opts.scheduler !== false) void this.connectors.start();
    this.workday?.stop();
    this.workday = new WorkdayService(this, { openBrowser: this.opts.desktop ? (url) => this.opts.desktop!.openExternal(url) : undefined, ...this.opts.workday });
    if (this.opts.scheduler !== false) this.workday.start();
    this.challenges?.stop();
    this.challenges = new ChallengeService(this);
    if (this.opts.scheduler !== false) this.challenges.start();
    this.sync?.stop();
    this.sync = new SyncService(this);
    if (this.opts.scheduler !== false) this.sync.start();
    this.refreshRoots();
  }

  private modelCache: { at: number; options: ChatModelOption[] } | null = null;

  /** Models a conversation can use with the active provider (API list cached for 10 minutes). */
  async chatModels(): Promise<ChatModels> {
    const ai = this.settings.get().ai;
    if (ai.provider === 'claude-code') {
      const def = CLAUDE_CODE_CHOICES.find((c) => c.id === ai.claudeCodeModel);
      return { provider: 'claude-code', defaultId: ai.claudeCodeModel, defaultLabel: def?.label ?? (ai.claudeCodeModel || 'Account default'), options: CLAUDE_CODE_CHOICES, source: 'builtin' };
    }
    let options = API_FALLBACK_MODELS;
    let source: ChatModels['source'] = 'builtin';
    if (this.modelCache && Date.now() - this.modelCache.at < 600_000) {
      options = this.modelCache.options;
      source = 'account';
    } else if ((await this.providerStatus()).configured) {
      try {
        const listed = (await this.anthropic.listModels()).filter((m) => /^claude-/.test(m.id));
        if (listed.length) {
          options = listed.map((m) => ({ id: m.id, label: m.displayName, description: describeModel(m.id) }));
          this.modelCache = { at: Date.now(), options };
          source = 'account';
        }
      } catch {
        /* fall back to the known list */
      }
    }
    const def = options.find((o) => o.id === ai.model);
    return { provider: 'anthropic', defaultId: ai.model, defaultLabel: def?.label ?? ai.model, options, source };
  }

  /** macOS notification (shown by the shell when FRIDAY is in the background and notifications are on). */
  notifyUser(title: string, body: string, link?: NotifyLink): void {
    if (this.settings.get().experience.notifications) this.opts.notify?.(title, body, link);
  }

  /** Emit an event to the UI (used by services outside the agent engine). */
  emitEvent(e: AgentEvent): void {
    this.emit(e);
  }

  briefing(): Promise<Briefing> {
    return generateBriefing(this);
  }

  /** Speak a reply with the user's voice settings (no-op when voice is off or unavailable). */
  speak(text: string, force = false): boolean {
    const v = this.settings.get().experience.voice;
    if (!force && !v.enabled) return false;
    if (v.provider === 'custom') {
      void this.speakCustom(text);
      return true;
    }
    return this.voice.speak(text, { voice: v.voice || undefined, rate: v.rate });
  }

  private customTtsAbort: AbortController | null = null;

  /** Synthesize with the user's own voice service and hand the audio to the renderer to play. */
  private async speakCustom(text: string): Promise<void> {
    const cfg = this.settings.get().experience.voice.custom;
    const clean = speechText(text);
    if (!clean) return;
    this.customTtsAbort?.abort();
    const ac = new AbortController();
    this.customTtsAbort = ac;
    this.voice.stop();
    this.emit({ type: 'voice', speaking: true });
    try {
      const key = await this.opts.credentials.get('tts_api_key');
      const r = await synthesizeCustom(this.opts.providerFetch ?? fetch, cfg, key, clean, ac.signal);
      if (ac.signal.aborted) return;
      this.emit({ type: 'speak_audio', audio: r.audio.toString('base64'), mime: r.mime });
    } catch (err) {
      this.emit({ type: 'voice', speaking: false });
      if (!ac.signal.aborted) this.logger.warn('system', 'voice.custom_failed', `Custom voice failed: ${(err as Error).message}`);
    }
  }

  /** Stop any speech (system `say` and custom audio). */
  stopSpeaking(): void {
    this.customTtsAbort?.abort();
    this.customTtsAbort = null;
    this.voice.stop();
    this.emit({ type: 'voice', speaking: false });
  }

  /** The provider selected in Settings → AI. */
  get provider(): AIProvider {
    return this.settings.get().ai.provider === 'claude-code' ? this.claudeCode : this.anthropic;
  }

  /** Tests may replace the API provider directly. */
  set provider(p: AIProvider) {
    this.anthropic = p;
  }

  /** The encrypted credential store (tokens never leave the main process). */
  get credentials(): CredentialStore {
    return this.opts.credentials;
  }

  /** The `claude` executable, if installed. */
  claudeCodeBinary(): Promise<string | null> {
    return this.claudeCode.binary();
  }

  toolServices(): ToolServices {
    return {
      paths: this.paths,
      pathGuard: this.pathGuard,
      tasks: this.tasks,
      conversations: this.conversations,
      memory: this.memory,
      projects: this.projects,
      skills: this.skills,
      toolchains: this.toolchains,
      scheduler: this.scheduler,
      logger: this.logger,
      settings: () => this.settings.get(),
      shortcuts: () => this.shortcuts,
      challenges: () => this.challenges,
      renameConversation: (id: string, title: string) => renameConversation(this, id, title),
      daily: () => this.daily,
      commandRules: this.commandRules,
      engineering: () => this.engineering,
      knowledge: () => this.knowledge,
      connectors: () => this.connectors,
      assistantName: () => this.chip.name,
    };
  }

  refreshRoots(): void {
    const s = this.settings.get();
    const roots = [this.workspaceDir(), ...s.workspace.authorizedDirectories.map((d) => path.resolve(expandHome(d))), ...(this.projects?.activePaths() ?? [])];
    this.pathGuard.setRoots(roots);
    this.pathGuard.setInternal(this.paths.root, [this.paths.workspace]);
  }

  // ---------------------------------------------------------------- credentials & provider

  async apiKey(): Promise<string | null> {
    return (await this.opts.credentials.get('anthropic_api_key')) ?? this.opts.envApiKey ?? null;
  }

  async providerStatus(force = false): Promise<ProviderStatus> {
    const providerId = this.settings.get().ai.provider;
    const lastCheck = this.kv.get<NonNullable<ProviderStatus['lastCheck']>>(`provider.lastCheck.${providerId}`) ?? undefined;
    if (providerId === 'claude-code') {
      const cc = await this.claudeCode.status(force);
      return {
        provider: providerId,
        configured: cc.found && cc.loggedIn,
        credentialSource: cc.found && cc.loggedIn ? 'claude-code' : 'none',
        claudeCode: cc,
        lastCheck,
        secureStorageAvailable: this.opts.credentials.isSecure(),
      };
    }
    const stored = await this.opts.credentials.get('anthropic_api_key');
    const source: ProviderStatus['credentialSource'] = stored ? 'keychain' : this.opts.envApiKey ? 'environment' : 'none';
    return {
      provider: providerId,
      configured: source !== 'none',
      credentialSource: source,
      lastCheck,
      secureStorageAvailable: this.opts.credentials.isSecure(),
    };
  }

  async setApiKey(raw: string): Promise<ProviderStatus> {
    const key = validateAnthropicKeyFormat(raw);
    await this.opts.credentials.set('anthropic_api_key', key);
    this.kv.set('provider.lastCheck.anthropic', null);
    this.logger.info('provider', 'credentials.updated', 'Anthropic API key stored in secure storage');
    return this.providerStatus();
  }

  async removeApiKey(): Promise<ProviderStatus> {
    await this.opts.credentials.delete('anthropic_api_key');
    this.kv.set('provider.lastCheck.anthropic', null);
    this.logger.info('provider', 'credentials.removed', 'Anthropic API key removed from secure storage');
    return this.providerStatus();
  }

  async testProvider(): Promise<ProviderStatus> {
    const ai = this.settings.get().ai;
    const model = ai.provider === 'claude-code' ? ai.claudeCodeModel || 'account default' : ai.model;
    let result: { ok: boolean; message: string; model?: string };
    try {
      result = await this.provider.validateConfiguration(model);
    } catch (err) {
      const fe = err instanceof FridayError ? err : new FridayError('provider', (err as Error).message);
      result = { ok: false, message: fe.message + (fe.suggestedAction ? ` ${fe.suggestedAction}` : '') };
    }
    this.kv.set(`provider.lastCheck.${ai.provider}`, { ok: result.ok, at: nowIso(), message: result.message, model });
    this.logger.log(result.ok ? 'info' : 'warn', 'provider', 'provider.tested', `Connection test ${result.ok ? 'succeeded' : 'failed'}: ${result.message}`, { model });
    return this.providerStatus(true);
  }

  // ---------------------------------------------------------------- dashboard & info

  info(): AppInfo {
    return {
      chip: toIdentity(this.chip),
      version: this.opts.appVersion,
      dataDir: this.paths.root,
      electron: this.opts.versions?.electron ?? process.versions.electron ?? 'n/a',
      node: this.opts.versions?.node ?? process.versions.node,
      platform: `${process.platform} ${process.arch}`,
      startupWarnings: [...this.startupWarnings],
    };
  }

  async dashboard(): Promise<DashboardData> {
    if (!this.storageCache || Date.now() - this.storageCache.at > 60_000) {
      const [dataDirBytes, workspaceBytes] = await Promise.all([dirSize(this.paths.root, 50_000), dirSize(this.workspaceDir(), 50_000)]);
      let databaseBytes = 0;
      try {
        databaseBytes = (await fs.stat(this.paths.databaseFile)).size;
      } catch {
        /* none */
      }
      this.storageCache = { at: Date.now(), value: { dataDirBytes, databaseBytes, workspaceBytes } };
    }
    return {
      recentConversations: this.conversations.list({ limit: 6 }),
      activeTasks: this.tasks.list({ status: 'active', limit: 10 }),
      recentCompletedTasks: this.tasks.list({ status: 'completed', limit: 6 }),
      recentProjects: this.projectRepo.list().slice(0, 6),
      recentActivity: this.activity.list({ limit: 12 }),
      pendingApprovals: this.tasks.approvals({ status: 'pending', limit: 20 }),
      counts: {
        conversations: this.conversations.count(),
        memories: this.memory.count(),
        projects: this.projectRepo.list().length,
        tasksCompleted: this.tasks.countByStatus('completed'),
        tasksFailed: this.tasks.countByStatus('failed'),
      },
      provider: await this.providerStatus(),
      storage: this.storageCache.value,
    };
  }

  async diagnostics(): Promise<string> {
    const info = this.info();
    const status = await this.providerStatus();
    const toolchains = await this.toolchains.detect();
    const s = this.settings.get();
    const lines = [
      `FRIDAY diagnostics — ${nowIso()}`,
      `Version: ${info.version} · Electron ${info.electron} · Node ${info.node} · ${info.platform}`,
      `Data directory: ${info.dataDir}`,
      `Provider: ${s.ai.provider} · model ${s.ai.model} · credentials: ${status.credentialSource} · secure storage: ${status.secureStorageAvailable}`,
      `Last connection test: ${status.lastCheck ? `${status.lastCheck.ok ? 'OK' : 'FAILED'} at ${status.lastCheck.at} — ${status.lastCheck.message}` : 'never'}`,
      `Autonomy: ${s.permissions.autonomy} · authorized roots: ${this.pathGuard.getRoots().join(', ')}`,
      `Startup warnings: ${info.startupWarnings.length ? info.startupWarnings.join(' | ') : 'none'}`,
      'Toolchains:',
      ...toolchains.map((t) => `  ${t.available ? '✓' : '✗'} ${t.name} ${t.version ?? ''}`),
      'Recent errors:',
      ...this.activity.list({ level: 'error', limit: 20 }).map((e) => `  ${e.createdAt} [${e.category}] ${e.summary}`),
    ];
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- backup & restore

  async restoreBackup(archive: string): Promise<{ restoredFrom: string; safetyBackup: string }> {
    if (this.engine.activeRuns().length) throw new FridayError('conflict', 'Stop running tasks before restoring a backup.');
    const res = await this.backups.extractAndValidate(archive);
    try {
      if (!res.valid || !res.manifest || !res.dir) throw new FridayError('validation', 'The backup failed validation and was not restored.', { details: res.problems.join('\n') });
      const safety = await this.backups.create('full');
      this.logger.info('backup', 'backup.safety', `Safety backup created before restore: ${safety.path}`);
      this.db.close();
      try {
        await this.backups.applyExtracted(res.dir, res.manifest);
      } finally {
        this.chip = await ensureChipManifest(this.paths.root, this.chip.name);
        await this.settings.load();
        await this.openDb();
      }
      this.logger.warn('backup', 'backup.restored', `Restored ${res.manifest.scope} backup from ${archive}`, { createdAt: res.manifest.createdAt });
      return { restoredFrom: archive, safetyBackup: safety.path };
    } finally {
      if (res.dir) await fs.rm(res.dir, { recursive: true, force: true });
    }
  }

  // ---------------------------------------------------------------- automatic backups

  private autoBackupRunning = false;

  private backupIntervalMs(): number | null {
    const f = this.settings.get().backup.frequency;
    return f === 'daily' ? 86_400_000 : f === 'weekly' ? 7 * 86_400_000 : null;
  }

  async autoBackupStatus(): Promise<AutoBackupStatus> {
    const b = this.settings.get().backup;
    const last = this.kv.get<{ at: string | null; path: string | null; error: string | null }>('backup.auto.last') ?? { at: null, path: null, error: null };
    const interval = this.backupIntervalMs();
    const enabled = !!b.autoBackupDir && interval !== null;
    let backups: AutoBackupStatus['backups'] = [];
    if (b.autoBackupDir) {
      try {
        const names = (await fs.readdir(b.autoBackupDir)).filter((n) => /^friday-auto-.*\.tar\.gz$/.test(n)).sort().reverse();
        backups = await Promise.all(
          names.map(async (n) => {
            const st = await fs.stat(path.join(b.autoBackupDir, n));
            return { path: path.join(b.autoBackupDir, n), bytes: st.size, createdAt: st.mtime.toISOString() };
          }),
        );
      } catch {
        /* folder missing or unavailable (e.g. disk not connected) */
      }
    }
    const nextDueAt = enabled ? (last.at ? new Date(new Date(last.at).getTime() + interval!).toISOString() : nowIso()) : null;
    return { enabled, dir: b.autoBackupDir || null, frequency: b.frequency, lastBackupAt: last.at, lastBackupPath: last.path, lastError: last.error, nextDueAt, backups };
  }

  /**
   * Write a verified full backup into the configured backup folder when one is due (or when forced),
   * then keep only the newest `keep` automatic archives there.
   */
  async runAutoBackup(force = false): Promise<AutoBackupStatus> {
    const b = this.settings.get().backup;
    if (!b.autoBackupDir) {
      if (force) throw new FridayError('config', 'Choose a backup folder first.');
      return this.autoBackupStatus();
    }
    const status = await this.autoBackupStatus();
    const due = force || (status.enabled && (status.backups.length === 0 || !status.nextDueAt || new Date(status.nextDueAt).getTime() <= Date.now()));
    if (!due || this.autoBackupRunning) return status;
    this.autoBackupRunning = true;
    try {
      await fs.mkdir(b.autoBackupDir, { recursive: true });
      const r = await this.backups.create('full', { outDir: b.autoBackupDir, prefix: 'friday-auto' });
      const v = await this.backups.validate(r.path);
      if (!v.valid) throw new FridayError('storage', `The new backup failed verification: ${v.problems.join('; ')}`);
      const names = (await fs.readdir(b.autoBackupDir)).filter((n) => /^friday-auto-.*\.tar\.gz$/.test(n)).sort();
      for (const old of names.slice(0, Math.max(0, names.length - b.keep))) await fs.rm(path.join(b.autoBackupDir, old), { force: true });
      this.kv.set('backup.auto.last', { at: nowIso(), path: r.path, error: null });
      this.logger.info('backup', 'backup.auto', `Automatic backup written to ${r.path} (${Math.round(r.bytes / 1024)} KB)`);
    } catch (err) {
      const message = (err as Error).message;
      const prev = this.kv.get<{ at: string | null; path: string | null }>('backup.auto.last');
      this.kv.set('backup.auto.last', { at: prev?.at ?? null, path: prev?.path ?? null, error: message });
      this.logger.error('backup', 'backup.auto_failed', `Automatic backup failed: ${message}`, { dir: b.autoBackupDir });
      if (force) throw err;
    } finally {
      this.autoBackupRunning = false;
    }
    return this.autoBackupStatus();
  }

  // ---------------------------------------------------------------- data folder relocation

  inspectDataFolder(chosen: string): Promise<DataFolderInfo> {
    return inspectDataFolder(chosen, this.paths.root);
  }

  /**
   * Prepare a switch to another data folder. `copy` copies the current data there and verifies it
   * (the original stays in place as a fallback); `switch` uses a folder that already holds FRIDAY data.
   * The Electron shell then records the new location and relaunches.
   */
  async relocateData(chosen: string, mode: 'copy' | 'switch'): Promise<{ newDataDir: string; copied: boolean }> {
    if (this.engine.activeRuns().length) throw new FridayError('conflict', 'Stop running tasks before changing the data folder.');
    const info = await this.inspectDataFolder(chosen);
    if (info.problem) throw new FridayError('validation', info.problem);
    if (mode === 'switch' && !info.hasFridayData) throw new FridayError('validation', 'That folder does not contain FRIDAY data.');
    if (mode === 'copy' && info.hasFridayData) throw new FridayError('conflict', 'That folder already contains FRIDAY data. Use it instead, or pick an empty folder.');
    if (mode === 'copy') await this.copyDataTo(info.proposedDataDir);
    this.logger.warn('system', 'datadir.relocated', `Data folder will change to ${info.proposedDataDir} (${mode === 'copy' ? 'copied and verified' : 'existing data'}) after restart. Previous folder kept at ${this.paths.root}.`);
    return { newDataDir: info.proposedDataDir, copied: mode === 'copy' };
  }

  /** Copy this chip's whole data folder to `target` (consistent: the database is checkpointed and closed meanwhile). */
  async copyDataTo(target: string): Promise<void> {
    if (this.engine.activeRuns().length) throw new FridayError('conflict', 'Stop running tasks first.');
    this.db.pragma('wal_checkpoint(TRUNCATE)');
    this.db.close();
    try {
      await copyDataDir(this.paths.root, target);
    } finally {
      await this.openDb();
    }
  }

  async close(): Promise<void> {
    this.imports?.cancelDistill();
    this.shortcuts?.cancelAll();
    this.challenges?.stop();
    this.triggers?.stop();
    this.daily?.stop();
    this.knowledge?.stop();
    await this.connectors?.stop();
    this.workday?.stop();
    this.sync?.stop();
    this.scheduler?.stop();
    this.voice?.stop();
    this.engine?.stop();
    await this.engine?.waitForIdle();
    try {
      this.db?.close();
    } catch {
      /* already closed */
    }
  }
}
