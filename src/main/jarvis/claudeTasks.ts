import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ClaudeBackgroundTask } from '@shared/types';
import { redact } from '../core/redact';

type Json = Record<string, unknown>;

/** One entry of Claude Code's live session registry (~/.claude/sessions/<pid>.json). */
export interface RegistryEntry {
  pid: number;
  sessionId: string | null;
  cwd: string | null;
  status: string | null;
  name: string | null;
  entrypoint: string | null;
  kind: string | null;
  startedAt: number | null;
}

export const claudeConfigDir = (): string => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

/** Read the session registry. Only `<pid>.json` files are read — never the `.key` files beside them. */
export async function readSessionRegistry(dir = claudeConfigDir()): Promise<Map<number, RegistryEntry>> {
  const out = new Map<number, RegistryEntry>();
  const sdir = path.join(dir, 'sessions');
  const names = await fs.readdir(sdir).catch(() => [] as string[]);
  for (const n of names) {
    if (!/^\d+\.json$/.test(n)) continue;
    try {
      const d = JSON.parse(await fs.readFile(path.join(sdir, n), 'utf8')) as Json;
      const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
      const pid = Number(d.pid);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      out.set(pid, { pid, sessionId: str(d.sessionId), cwd: str(d.cwd), status: str(d.status), name: str(d.name), entrypoint: str(d.entrypoint), kind: str(d.kind), startedAt: typeof d.startedAt === 'number' ? d.startedAt : null });
    } catch {
      /* being rewritten — next poll */
    }
  }
  return out;
}

export function hostFromEntrypoint(e: string | null): string | null {
  if (!e) return null;
  if (/vscode/i.test(e)) return 'VS Code';
  if (/jetbrains|intellij/i.test(e)) return 'JetBrains IDE';
  if (/desktop/i.test(e)) return 'Claude app';
  if (/sdk/i.test(e)) return 'Agent SDK';
  if (/cli/i.test(e)) return 'Terminal';
  return null;
}

const tag = (s: string, t: string): string | null => {
  const m = new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(s);
  return m ? m[1]!.trim() : null;
};
const decode = (s: string) => s.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const short = (s: string, n = 90) => {
  const one = redact(s).replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const NOTIFY_STATUS: Record<string, ClaudeBackgroundTask['status']> = { completed: 'completed', failed: 'failed', killed: 'killed', stopped: 'stopped', error: 'failed' };

/**
 * Follows one session transcript (JSONL) incrementally and tracks its background work:
 * background shell commands (`run_in_background`) and subagents (`Agent`), from launch to the
 * `<task-notification>` that reports completed / failed / killed / stopped.
 */
export class TranscriptTaskTracker {
  private offset = 0;
  private rest = '';
  private tasks = new Map<string, ClaudeBackgroundTask & { outputFile: string | null }>();
  private stopRequests = new Map<string, string>(); // TaskStop tool_use id → task id

  constructor(readonly file: string) {}

  /** Read whatever was appended since the last call. */
  async update(): Promise<void> {
    const fh = await fs.open(this.file, 'r').catch(() => null);
    if (!fh) return;
    try {
      const { size } = await fh.stat();
      if (size < this.offset) {
        this.offset = 0; // rewritten
        this.rest = '';
        this.tasks.clear();
      }
      const buf = Buffer.alloc(1 << 20);
      while (this.offset < size) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, this.offset);
        if (!bytesRead) break;
        this.offset += bytesRead;
        const lines = (this.rest + buf.subarray(0, bytesRead).toString('utf8')).split('\n');
        this.rest = lines.pop() ?? '';
        for (const l of lines) this.line(l);
      }
    } finally {
      await fh.close();
    }
  }

  private line(l: string): void {
    // Cheap pre-filters: most lines are irrelevant and some are huge.
    const relevant = l.includes('run_in_background') || l.includes('"name":"Agent"') || l.includes('"name":"TaskStop"') || l.includes('task-notification');
    let toolResultFor: string | null = null;
    if (!relevant) {
      const m = /"tool_use_id":"([^"]+)"/.exec(l);
      if (!m || (!this.tasks.has(m[1]!) && !this.stopRequests.has(m[1]!))) return;
      toolResultFor = m[1]!;
    }
    let d: Json;
    try {
      d = JSON.parse(l) as Json;
    } catch {
      return;
    }
    if (d.isSidechain) return;
    const ts = typeof d.timestamp === 'string' ? d.timestamp : new Date().toISOString();
    const content = (d.message as Json | undefined)?.content;

    if (d.type === 'assistant' && Array.isArray(content)) {
      for (const b of content as Json[]) {
        if (b.type !== 'tool_use' || typeof b.id !== 'string') continue;
        const input = (b.input ?? {}) as Json;
        if (b.name === 'Agent' || b.name === 'Task') {
          const title = String(input.description ?? input.subagent_type ?? 'Subagent');
          this.tasks.set(b.id, { id: b.id, taskId: null, kind: 'agent', title: short(title), detail: typeof input.subagent_type === 'string' ? input.subagent_type : null, status: 'running', startedAt: ts, endedAt: null, summary: null, lastOutputAt: null, outputBytes: null, outputFile: null });
        } else if (input.run_in_background === true) {
          const title = String(input.description || input.command || input.prompt || b.name);
          this.tasks.set(b.id, { id: b.id, taskId: null, kind: b.name === 'Bash' ? 'shell' : 'other', title: short(title), detail: b.name === 'Bash' ? null : String(b.name), status: 'running', startedAt: ts, endedAt: null, summary: null, lastOutputAt: null, outputBytes: null, outputFile: null });
        } else if (b.name === 'TaskStop' && typeof input.task_id === 'string') {
          this.stopRequests.set(b.id, input.task_id);
        }
      }
      return;
    }

    if (d.type === 'user' && Array.isArray(content)) {
      for (const b of content as Json[]) {
        if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
        if (toolResultFor && b.tool_use_id !== toolResultFor && !this.tasks.has(b.tool_use_id) && !this.stopRequests.has(b.tool_use_id)) continue;
        const stopFor = this.stopRequests.get(b.tool_use_id);
        if (stopFor) {
          this.stopRequests.delete(b.tool_use_id);
          if (b.is_error !== true) this.finish((t) => t.taskId === stopFor, 'killed', ts, null);
          continue;
        }
        const t = this.tasks.get(b.tool_use_id);
        if (!t) continue;
        const r = (d.toolUseResult ?? {}) as Json;
        if (typeof r.backgroundTaskId === 'string') t.taskId = r.backgroundTaskId;
        if (typeof r.agentId === 'string') t.taskId = r.agentId;
        const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? (b.content as Json[]).map((c) => String(c.text ?? '')).join('\n') : '';
        const out = /Output is being written to: (\S+?\.output)/.exec(text);
        if (out) t.outputFile = out[1]!;
        if (!t.taskId) t.taskId = /with ID: ([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? null;
        if (b.is_error === true) this.done(t, 'failed', ts, null);
        else if (t.kind === 'agent') {
          const st = String(r.status ?? '');
          if (st === 'completed') this.done(t, 'completed', ts, null);
          else if (st === 'failed' || st === 'error') this.done(t, 'failed', ts, null);
        }
      }
    }

    // Completion notifications arrive as queued prompts, attachments or user text.
    if (l.includes('task-notification')) {
      const raw = typeof d.content === 'string' ? d.content : typeof content === 'string' ? content : typeof (d.attachment as Json | undefined)?.prompt === 'string' ? String((d.attachment as Json).prompt) : '';
      if (!raw.includes('<task-notification>')) return;
      if (d.type === 'queue-operation' && d.operation !== 'enqueue') return;
      const status = NOTIFY_STATUS[tag(raw, 'status') ?? ''] ?? 'completed';
      const summary = tag(raw, 'summary');
      const toolUseId = tag(raw, 'tool-use-id');
      const taskId = tag(raw, 'task-id');
      const ids = new Set([taskId, ...(/Task ids?: ([\w, -]+)/.exec(summary ?? '')?.[1]?.split(/[,\s]+/) ?? [])].filter(Boolean) as string[]);
      this.finish((t) => (toolUseId !== null && t.id === toolUseId) || (t.taskId !== null && ids.has(t.taskId)), status, ts, summary ? short(decode(summary), 160) : null);
    }
  }

  private done(t: ClaudeBackgroundTask, status: ClaudeBackgroundTask['status'], at: string, summary: string | null): void {
    if (t.status !== 'running') return;
    t.status = status;
    t.endedAt = at;
    if (summary) t.summary = summary;
  }

  private finish(match: (t: ClaudeBackgroundTask) => boolean, status: ClaudeBackgroundTask['status'], at: string, summary: string | null): void {
    for (const t of this.tasks.values()) if (match(t)) this.done(t, status, at, summary);
  }

  /** Running tasks plus those that finished within `recentMs`, newest first. Output files are only stat()ed, never read. */
  async list(opts: { alive: boolean; recentMs?: number; now?: number } = { alive: true }): Promise<ClaudeBackgroundTask[]> {
    const now = opts.now ?? Date.now();
    const recent = opts.recentMs ?? 15 * 60_000;
    const out: ClaudeBackgroundTask[] = [];
    for (const t of this.tasks.values()) {
      const running = t.status === 'running';
      if (!running && (!t.endedAt || now - Date.parse(t.endedAt) > recent)) continue;
      const { outputFile, ...pub } = t;
      const copy: ClaudeBackgroundTask = { ...pub };
      if (running && !opts.alive) {
        copy.status = 'stopped';
        copy.summary = 'The Claude Code session ended before this finished.';
      }
      if (outputFile && running && /^\/(private\/)?(tmp|var)\/.*\/tasks\/[\w-]+\.output$/.test(outputFile)) {
        const st = await fs.stat(outputFile).catch(() => null);
        if (st) {
          copy.lastOutputAt = st.mtime.toISOString();
          copy.outputBytes = st.size;
        }
      }
      out.push(copy);
    }
    return out.sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt.localeCompare(a.startedAt));
  }
}

/** Find a session's transcript: <config>/projects/<encoded cwd>/<sessionId>.jsonl. */
export async function findTranscript(sessionId: string, cwd: string | null, dir = claudeConfigDir()): Promise<string | null> {
  const projects = path.join(dir, 'projects');
  if (cwd) {
    const guess = path.join(projects, cwd.replace(/[^A-Za-z0-9]/g, '-'), `${sessionId}.jsonl`);
    if (await fs.stat(guess).catch(() => null)) return guess;
  }
  for (const p of await fs.readdir(projects).catch(() => [] as string[])) {
    const f = path.join(projects, p, `${sessionId}.jsonl`);
    if (await fs.stat(f).catch(() => null)) return f;
  }
  return null;
}
