import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { ActivityCategory, ActivityLog, LogLevel } from '@shared/types';
import type { ActivityRepo } from '../db/repos';
import { redact, redactValue } from './redact';
import { today, truncate } from './util';

const MAX_DETAIL_CHARS = 8000;

/**
 * Structured logger. Every entry is redacted before it is written to either the
 * activity_logs table (user-visible audit trail) or the JSONL diagnostic log file.
 */
export class Logger {
  private repo: ActivityRepo | null = null;
  private listeners = new Set<(entry: ActivityLog) => void>();

  constructor(private readonly logDir: string | null) {
    if (logDir) mkdirSync(logDir, { recursive: true });
  }

  attach(repo: ActivityRepo | null): void {
    this.repo = repo;
  }

  onEntry(listener: (entry: ActivityLog) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  log(level: LogLevel, category: ActivityCategory, action: string, summary: string, details?: unknown, taskId: string | null = null): void {
    const safeSummary = truncate(redact(summary), 1000);
    let safeDetails: unknown = details === undefined ? null : redactValue(details);
    const serialized = safeDetails == null ? '' : JSON.stringify(safeDetails);
    if (serialized.length > MAX_DETAIL_CHARS) safeDetails = { truncated: true, preview: serialized.slice(0, MAX_DETAIL_CHARS) };

    let entry: ActivityLog | null = null;
    if (this.repo && level !== 'debug') {
      try {
        entry = this.repo.insert({ level, category, action, summary: safeSummary, details: safeDetails, taskId });
      } catch (err) {
        this.writeFile({ level: 'error', category: 'system', action: 'log.write_failed', summary: (err as Error).message });
      }
    }
    this.writeFile({ level, category, action, summary: safeSummary, details: safeDetails, taskId });
    if (entry) for (const l of this.listeners) l(entry);
  }

  info(category: ActivityCategory, action: string, summary: string, details?: unknown, taskId?: string | null): void {
    this.log('info', category, action, summary, details, taskId ?? null);
  }
  warn(category: ActivityCategory, action: string, summary: string, details?: unknown, taskId?: string | null): void {
    this.log('warn', category, action, summary, details, taskId ?? null);
  }
  error(category: ActivityCategory, action: string, summary: string, details?: unknown, taskId?: string | null): void {
    this.log('error', category, action, summary, details, taskId ?? null);
  }
  debug(category: ActivityCategory, action: string, summary: string, details?: unknown): void {
    this.log('debug', category, action, summary, details, null);
  }

  /** Delete JSONL log files older than the retention window. */
  pruneFiles(retentionDays: number): number {
    if (!this.logDir) return 0;
    const cutoff = Date.now() - retentionDays * 86_400_000;
    let removed = 0;
    for (const name of readdirSync(this.logDir)) {
      if (!/^friday-\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)) continue;
      const p = path.join(this.logDir, name);
      try {
        if (statSync(p).mtimeMs < cutoff) {
          unlinkSync(p);
          removed++;
        }
      } catch {
        /* ignore */
      }
    }
    return removed;
  }

  private writeFile(record: Record<string, unknown>): void {
    if (!this.logDir) return;
    try {
      appendFileSync(path.join(this.logDir, `friday-${today()}.jsonl`), JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n');
    } catch {
      /* logging must never crash the app */
    }
  }
}
