import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SyncRun, SyncStatus } from '@shared/types';
import { toFridayError } from '../core/errors';
import { nowIso } from '../core/util';
import { runProcess } from '../tools/processRunner';
import type { FridayApp } from '../services/app';
import { loadClaudeAiExport } from './claudeAi';
import { loadClaudeCode } from './claudeCode';

const TICK_MS = 60_000;
const HISTORY = 30;
/** A download is considered finished once the file hasn't changed for this long. */
const SETTLE_MS = 15_000;
const MAX_EXPORT_BYTES = 4 * 1024 ** 3;
/** Auto-propose skips sessions touched recently (still in progress), so they aren't re-read every sync. */
const AUTO_PROPOSE_IDLE_MS = 30 * 60_000;

type FileMap = Record<string, number>;

/**
 * Live sync into the loaded chip:
 * - Claude Code: re-reads only session files changed since the last sync (new chats are added,
 *   grown chats refreshed) plus memory notes, on an interval.
 * - claude.ai: there is no API for chat history, so a chosen folder (e.g. Downloads) is watched
 *   and each new export .zip is imported once it has finished downloading.
 * All state lives in the chip's database, so each chip syncs independently.
 */
export class SyncService {
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private busy: Promise<void> | null = null;

  constructor(private readonly app: FridayApp) {}

  start(): void {
    this.stop();
    this.first = setTimeout(() => void this.tick(), 8_000);
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.first.unref?.();
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = this.first = null;
  }

  private get settings() {
    return this.app.settings.get().sync;
  }

  status(): SyncStatus {
    const s = this.settings;
    const last = this.app.kv.get<string>('sync:claude-code:lastRunAt');
    const ai = this.history().find((r) => r.source === 'claude.ai' && !r.error && r.file);
    return {
      running: this.busy !== null,
      claudeCode: {
        enabled: s.claudeCode.enabled && !!s.claudeCode.dir,
        dir: s.claudeCode.dir || null,
        lastRunAt: last,
        nextRunAt: s.claudeCode.enabled && s.claudeCode.dir ? new Date((last ? Date.parse(last) : Date.now()) + s.claudeCode.intervalMinutes * 60_000).toISOString() : null,
        trackedSessions: Object.keys(this.app.kv.get<FileMap>('sync:claude-code:files') ?? {}).length,
      },
      claudeAi: { enabled: s.claudeAi.enabled && !!s.claudeAi.watchDir, watchDir: s.claudeAi.watchDir || null, lastImportAt: ai?.at ?? null, lastFile: ai?.file ?? null },
      history: this.history(),
    };
  }

  history(): SyncRun[] {
    return this.app.kv.get<SyncRun[]>('sync:history') ?? [];
  }

  /** Periodic check: Claude Code when its interval is due; the watched folder every tick. */
  async tick(): Promise<void> {
    const s = this.settings;
    const last = this.app.kv.get<string>('sync:claude-code:lastRunAt');
    const ccDue = s.claudeCode.enabled && !!s.claudeCode.dir && (!last || Date.now() - Date.parse(last) >= s.claudeCode.intervalMinutes * 60_000);
    const aiOn = s.claudeAi.enabled && !!s.claudeAi.watchDir;
    if (!ccDue && !aiOn) return;
    await this.exclusive(async () => {
      if (ccDue) await this.syncClaudeCode('auto');
      if (aiOn) await this.scanClaudeAi('auto');
    });
  }

  /** Manual "Sync now". Runs even when automatic sync is off, as long as a folder is set. */
  async runNow(source: 'claude.ai' | 'claude-code' | 'all'): Promise<SyncRun[]> {
    const runs: SyncRun[] = [];
    await this.exclusive(async () => {
      if (source !== 'claude.ai' && this.settings.claudeCode.dir) runs.push(await this.syncClaudeCode('manual'));
      if (source !== 'claude-code' && this.settings.claudeAi.watchDir) runs.push(...(await this.scanClaudeAi('manual')));
    });
    return runs;
  }

  private async exclusive(fn: () => Promise<void>): Promise<void> {
    while (this.busy) await this.busy;
    const p = fn().finally(() => (this.busy = null));
    this.busy = p.catch(() => undefined);
    await p;
  }

  private record(run: SyncRun, announce: boolean): SyncRun {
    if (announce || run.error || run.imported || run.updated || run.docs) {
      this.app.kv.set('sync:history', [run, ...this.history()].slice(0, HISTORY));
      this.app.emitEvent({ type: 'sync_completed', run });
    }
    if (run.error) this.app.logger.warn('memory', 'sync.failed', `${run.source} sync failed: ${run.error}`);
    else if (run.imported || run.updated || run.docs)
      this.app.logger.info('memory', 'sync.completed', `${run.source} sync: ${run.imported} new, ${run.updated} updated conversations, ${run.docs} notes`, { file: run.file });
    return run;
  }

  async syncClaudeCode(trigger: SyncRun['trigger']): Promise<SyncRun> {
    const dir = this.settings.claudeCode.dir;
    const base: SyncRun = { source: 'claude-code', trigger, at: nowIso(), imported: 0, updated: 0, docs: 0, file: null, error: null };
    try {
      const known = this.app.kv.get<FileMap>('sync:claude-code:files') ?? {};
      const seen: FileMap = {};
      const bundle = await loadClaudeCode(dir, {
        fileFilter: (file, mtime) => {
          if (known[file] === mtime) return false;
          seen[file] = mtime;
          return true;
        },
      });
      const r = await this.app.imports.ingest('claude-code', bundle, { conversations: true, knowledge: true });
      this.app.kv.set('sync:claude-code:files', { ...known, ...seen });
      this.app.kv.set('sync:claude-code:lastRunAt', base.at);
      const run = this.record({ ...base, imported: r.importedConversations, updated: r.updatedConversations, docs: r.docsWritten }, trigger === 'manual');
      if ((run.imported || run.updated) && this.settings.claudeCode.autoPropose) this.autoPropose();
      return run;
    } catch (err) {
      this.app.kv.set('sync:claude-code:lastRunAt', base.at);
      return this.record({ ...base, error: toFridayError(err).message }, true);
    }
  }

  /** Import each new claude.ai export zip found in the watched folder (once per file version). */
  async scanClaudeAi(trigger: SyncRun['trigger']): Promise<SyncRun[]> {
    const dir = this.settings.claudeAi.watchDir;
    const seen = this.app.kv.get<FileMap>('sync:claude.ai:seen') ?? {};
    const runs: SyncRun[] = [];
    let entries: string[];
    try {
      entries = (await fs.readdir(dir)).filter((n) => /\.zip$/i.test(n) && !n.startsWith('.'));
    } catch (err) {
      return [this.record({ source: 'claude.ai', trigger, at: nowIso(), imported: 0, updated: 0, docs: 0, file: null, error: `Cannot read ${dir}: ${toFridayError(err).message}` }, true)];
    }
    for (const name of entries) {
      const file = path.join(dir, name);
      const st = await fs.stat(file).catch(() => null);
      if (!st?.isFile() || seen[file] === st.mtimeMs || st.size > MAX_EXPORT_BYTES) continue;
      if (Date.now() - st.mtimeMs < SETTLE_MS) continue; // still downloading — next tick
      const isExport = await this.looksLikeClaudeExport(file);
      seen[file] = st.mtimeMs;
      this.app.kv.set('sync:claude.ai:seen', seen);
      if (!isExport) continue;
      const base: SyncRun = { source: 'claude.ai', trigger, at: nowIso(), imported: 0, updated: 0, docs: 0, file: name, error: null };
      try {
        const r = await this.app.imports.ingest('claude.ai', await loadClaudeAiExport(file), { conversations: true, knowledge: true });
        const run = this.record({ ...base, imported: r.importedConversations, updated: r.updatedConversations, docs: r.docsWritten }, true);
        if (run.imported || run.updated) this.app.notifyUser(`Claude export synced — ${this.app.chip.name}`, `${run.imported} new and ${run.updated} updated conversations from ${name}`, { route: 'memory' });
        runs.push(run);
      } catch (err) {
        runs.push(this.record({ ...base, error: toFridayError(err).message }, true));
      }
    }
    if (trigger === 'manual' && !runs.length) runs.push(this.record({ source: 'claude.ai', trigger, at: nowIso(), imported: 0, updated: 0, docs: 0, file: null, error: null }, true));
    return runs;
  }

  /** A claude.ai export is a zip with conversations.json (listed without extracting). */
  private async looksLikeClaudeExport(file: string): Promise<boolean> {
    const r = await runProcess('/usr/bin/unzip', ['-Z1', file], { cwd: path.dirname(file), timeoutMs: 60_000, maxOutputChars: 2_000_000 });
    return r.exitCode === 0 && r.stdout.split('\n').some((l) => /(^|\/)conversations\.json$/.test(l.trim()));
  }

  private autoPropose(): void {
    if (this.app.imports.running) return;
    void this.app.imports.distill(10, { idleMs: AUTO_PROPOSE_IDLE_MS }).catch((err: Error) => this.app.logger.warn('memory', 'sync.autopropose_failed', err.message));
  }
}
