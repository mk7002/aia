import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Briefing, BriefingItem } from '@shared/types';
import { today } from '../core/util';
import { runProcess } from '../tools/processRunner';
import { which } from '../projects/toolchains';
import { isScheduledOn, stats } from '@shared/challenges';
import type { FridayApp } from '../services/app';

export function greeting(now: Date, addressAs: string): string {
  const h = now.getHours();
  const part = h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : h < 22 ? 'Good evening' : 'Working late';
  return addressAs.trim() ? `${part}, ${addressAs.trim()}.` : `${part}.`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** `git status --porcelain=v1 --branch` → changed files and ahead/behind counts. */
export function parseGitStatus(out: string): { branch: string | null; changed: number; ahead: number; behind: number } {
  const lines = out.split('\n').filter(Boolean);
  const head = lines[0]?.startsWith('## ') ? lines.shift()!.slice(3) : '';
  return {
    branch: head ? head.split('...')[0]!.replace(/^No commits yet on /, '') : null,
    changed: lines.length,
    ahead: Number(/ahead (\d+)/.exec(head)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(head)?.[1] ?? 0),
  };
}

/**
 * A JARVIS-style status report assembled locally from FRIDAY's own data (no model call, no tokens):
 * approvals, tasks, projects' git state, routines, backups, provider and usage.
 */
export async function generateBriefing(app: FridayApp, now = new Date()): Promise<Briefing> {
  const s = app.settings.get();
  const items: BriefingItem[] = [];
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();

  const provider = await app.providerStatus();
  if (!provider.configured) {
    items.push({ id: 'provider', tone: 'alert', title: provider.provider === 'claude-code' ? 'Claude Code is not set up' : 'No Claude connection configured', detail: 'Chat and tasks need it — Settings → AI.', link: { route: 'settings' } });
  }

  const approvals = app.tasks.approvals({ status: 'pending', limit: 50 });
  if (approvals.length) items.push({ id: 'approvals', tone: 'alert', title: `${plural(approvals.length, 'action')} waiting for your approval`, detail: approvals[0]!.summary, link: { route: 'tasks' } });

  const running = app.tasks.list({ status: 'active', limit: 20 });
  if (running.length) items.push({ id: 'running', tone: 'info', title: `${plural(running.length, 'task')} in progress`, detail: running.map((t) => t.title).slice(0, 2).join(' · '), link: { route: 'tasks' } });

  const recentFailures = [...app.tasks.list({ status: 'failed', limit: 20 }), ...app.tasks.list({ status: 'interrupted', limit: 20 })].filter((t) => t.updatedAt >= dayAgo);
  if (recentFailures.length) items.push({ id: 'failures', tone: 'attention', title: `${plural(recentFailures.length, 'task')} failed or was interrupted in the last 24 hours`, detail: recentFailures[0]!.title, link: { route: 'tasks', id: recentFailures[0]!.id } });

  const pendingMemories = app.memory.list().filter((m) => m.status === 'pending_approval');
  if (pendingMemories.length) items.push({ id: 'memories', tone: 'attention', title: `${pendingMemories.length} ${pendingMemories.length === 1 ? 'memory' : 'memories'} proposed for review`, link: { route: 'memory' } });

  // Projects: git state of the most recently active repositories (bounded, fast).
  const git = await which('git');
  const projects = app.projects.list().filter((p) => p.status === 'active').slice(0, 6);
  if (git && projects.length) {
    const states = await Promise.all(
      projects.map(async (p) => {
        try {
          await fs.access(path.join(p.path, '.git'));
        } catch {
          return null;
        }
        const r = await runProcess(git, ['status', '--porcelain=v1', '--branch'], { cwd: p.path, timeoutMs: 4000 });
        return r.exitCode === 0 ? { p, st: parseGitStatus(r.stdout) } : null;
      }),
    );
    const dirty = states.filter((x): x is NonNullable<typeof x> => !!x && (x.st.changed > 0 || x.st.ahead > 0 || x.st.behind > 0));
    for (const { p, st } of dirty.slice(0, 3)) {
      const parts = [st.changed ? plural(st.changed, 'uncommitted change') : '', st.ahead ? `${st.ahead} ahead` : '', st.behind ? `${st.behind} behind` : ''].filter(Boolean);
      items.push({ id: `git-${p.id}`, tone: st.changed ? 'attention' : 'info', title: `${p.name}: ${parts.join(', ')}`, detail: st.branch ? `on ${st.branch}` : undefined, link: { route: 'projects', id: p.id } });
    }
    const checked = states.filter(Boolean).length;
    if (checked && !dirty.length) items.push({ id: 'git-clean', tone: 'ok', title: `${checked} ${checked === 1 ? 'repository' : 'repositories'} clean`, link: { route: 'projects' } });
  }

  // Routines due in the next 24 hours.
  const soon = app.scheduler.list().filter((r) => r.enabled && new Date(r.nextRunAt).getTime() - now.getTime() < 86_400_000);
  if (soon.length) {
    const next = soon[0]!;
    items.push({ id: 'routines', tone: 'info', title: `${plural(soon.length, 'routine')} scheduled in the next 24 hours`, detail: `Next: ${next.title} at ${new Date(next.nextRunAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`, link: { route: 'routines' } });
  }

  // Follow-ups noted in today's or yesterday's daily notes.
  const yesterday = today(new Date(now.getTime() - 86_400_000));
  const followUps: string[] = [];
  for (const day of [today(now), yesterday]) {
    const text = await app.store.readOptional(app.store.dailyRel(day));
    for (const line of text?.split('\n') ?? []) if (/^\s*-\s/.test(line) && /follow[- ]?up|\btodo\b|next step/i.test(line)) followUps.push(line.replace(/^\s*-\s*(\d\d:\d\d\s+)?/, '').trim());
  }
  if (followUps.length) items.push({ id: 'followups', tone: 'info', title: `${plural(followUps.length, 'follow-up')} from your notes`, detail: followUps[0], link: { route: 'memory' } });

  // Backups.
  const backup = await app.autoBackupStatus();
  if (backup.lastError) items.push({ id: 'backup', tone: 'alert', title: 'The last automatic backup failed', detail: backup.lastError, link: { route: 'memory' } });
  else if (!backup.enabled) items.push({ id: 'backup', tone: 'info', title: 'Automatic backups are off', detail: 'Turn them on in Memory → Backup & restore.', link: { route: 'memory' } });
  else if (backup.lastBackupAt && now.getTime() - new Date(backup.lastBackupAt).getTime() > 3 * 86_400_000) items.push({ id: 'backup', tone: 'attention', title: 'No backup in the last 3 days', detail: backup.dir ?? undefined, link: { route: 'memory' } });

  // Challenges due today.
  const todayKey = app.challenges.today();
  const due = app.challenges.list().filter((c) => isScheduledOn(c, todayKey));
  if (due.length) {
    const left = due.filter((c) => !['done', 'skipped'].includes(stats(c, todayKey).todayState));
    const best = Math.max(...due.map((c) => stats(c, todayKey).currentStreak));
    items.push(
      left.length
        ? { id: 'challenges', tone: 'info', title: `${left.length} of ${due.length} challenge${due.length === 1 ? '' : 's'} left today`, detail: `${left.slice(0, 3).map((c) => `${c.emoji} ${c.title}`).join(', ')}${best ? ` · best streak 🔥 ${best}` : ''}`, link: { route: 'challenges' } }
        : { id: 'challenges', tone: 'ok', title: 'All challenges done today', detail: best ? `Best streak 🔥 ${best} days` : undefined, link: { route: 'challenges' } },
    );
  }

  // Workday (Slack + Meet): what you owe people.
  try {
    const today = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    const open = app.workday?.listTasks({ status: ['new', 'in_progress', 'waiting', 'blocked'], review: ['proposed', 'confirmed'], limit: 500 }) ?? [];
    const overdue = open.filter((t) => t.deadline && t.deadline < today);
    const due = open.filter((t) => t.deadline === today);
    const replies = open.filter((t) => t.kind === 'request');
    const review = open.filter((t) => t.review === 'proposed');
    if (overdue.length) items.push({ id: 'work-overdue', tone: 'alert', title: `${plural(overdue.length, 'work task')} overdue`, detail: overdue[0]!.title, link: { route: 'workday' } });
    if (due.length) items.push({ id: 'work-due', tone: 'attention', title: `${plural(due.length, 'work task')} due today`, detail: due[0]!.title, link: { route: 'workday' } });
    if (replies.length) items.push({ id: 'work-replies', tone: 'attention', title: `${plural(replies.length, 'message')} waiting for your reply`, detail: replies[0]!.title, link: { route: 'workday' } });
    if (review.length) items.push({ id: 'work-review', tone: 'info', title: `${plural(review.length, 'task')} found in Slack/meetings to review`, link: { route: 'workday' } });
  } catch {
    /* Workday is optional */
  }

  // Knowledge graph: recurring problems, conflicting/outdated/undocumented decisions, related unfinished work.
  try {
    items.push(...(app.knowledge?.insights(now) ?? []));
  } catch {
    /* the graph is optional; the briefing must still render */
  }

  // Token usage has its own dashboard card, so it isn't repeated in the briefing.

  const alerts = items.filter((i) => i.tone === 'alert').length;
  const attention = items.filter((i) => i.tone === 'attention').length;
  const summary = alerts
    ? `${plural(alerts, 'item')} need${alerts === 1 ? 's' : ''} your attention.`
    : attention
      ? `All systems online. ${plural(attention, 'thing')} worth a look.`
      : 'All systems nominal.';
  const order = { alert: 0, attention: 1, info: 2, ok: 3 } as const;
  items.sort((a, b) => order[a.tone] - order[b.tone]);
  return { greeting: greeting(now, s.experience.addressAs), summary, items, generatedAt: now.toISOString() };
}
