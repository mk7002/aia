import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentEvent, AppInfo, AutoBackupStatus, DashboardData, DataFolderInfo, ProviderStatus } from '@shared/types';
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
import type { ToolServices } from '../tools/types';
import { ProjectService } from '../projects/projectService';
import { ToolchainService } from '../projects/toolchains';
import { SkillService } from '../skills/skillService';
import { ParityService } from '../parity/parityService';
import { BackupService } from '../backup/backupService';
import { copyDataDir, inspectDataFolder } from '../backup/dataFolder';
import { ensureChipManifest, toIdentity, type ChipManifest } from '../chips/chip';
import { ApprovalService } from '../agent/approvals';
import { ContextBuilder } from '../agent/contextBuilder';
import { AgentEngine } from '../agent/engine';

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
  /** Path to the `claude` executable (tests); normally auto-detected. */
  claudeCodeBinary?: string;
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
  parity!: ParityService;
  backups!: BackupService;
  approvals!: ApprovalService;
  registry!: ToolRegistry;
  context!: ContextBuilder;
  engine!: AgentEngine;
  /** Claude API provider (API key). */
  anthropic!: AIProvider;
  /** Claude Code provider (Claude subscription via the local CLI). */
  claudeCode!: ClaudeCodeProvider;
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

  private emit = (e: AgentEvent): void => this.emitFn(e);

  workspaceDir(): string {
    const custom = this.settings.get().workspace.defaultWorkspace.trim();
    return custom ? path.resolve(expandHome(custom)) : this.paths.workspace;
  }

  private async boot(): Promise<void> {
    if (this.opts.envApiKey) registerSecret(this.opts.envApiKey);
    this.chip = await ensureChipManifest(this.paths.root, this.opts.chipName ?? 'FRIDAY');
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
    this.parity = new ParityService(this.db, this.paths.exports, this.logger, () => this.settings.get().workspace.excludedNames);
    this.backups = new BackupService({ paths: this.paths, appVersion: this.opts.appVersion, db: () => this.db });
    this.approvals = new ApprovalService(this.tasks, this.logger, this.emit);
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
    for (const t of [...FILE_TOOLS, ...DEV_TOOLS, ...AGENT_TOOLS]) this.registry.register(t);
    this.context = new ContextBuilder({
      memory: this.memory,
      projects: this.projects,
      skills: this.skills,
      settings: () => this.settings.get(),
      workspaceDir: () => this.workspaceDir(),
      authorizedRoots: () => this.pathGuard.getRoots(),
      chipName: () => this.chip.name,
    });
    this.engine = new AgentEngine({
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
    this.refreshRoots();
  }

  /** The provider selected in Settings → AI. */
  get provider(): AIProvider {
    return this.settings.get().ai.provider === 'claude-code' ? this.claudeCode : this.anthropic;
  }

  /** Tests may replace the API provider directly. */
  set provider(p: AIProvider) {
    this.anthropic = p;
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
      parity: this.parity,
      toolchains: this.toolchains,
      logger: this.logger,
      settings: () => this.settings.get(),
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
    this.engine?.stop();
    await this.engine?.waitForIdle();
    try {
      this.db?.close();
    } catch {
      /* already closed */
    }
  }
}
