/** Morning standup and end-of-day wrap-up, written from what actually happened. */

export type DailyKind = 'standup' | 'wrapup';

export interface DailySchedule {
  enabled: boolean;
  /** HH:MM */
  time: string;
  /** ISO weekdays, 1 = Monday … 7 = Sunday. */
  days: number[];
}

export interface DailySettings {
  standup: DailySchedule;
  wrapup: DailySchedule;
}

export const DEFAULT_DAILY_SETTINGS: DailySettings = {
  standup: { enabled: true, time: '09:00', days: [1, 2, 3, 4, 5] },
  wrapup: { enabled: true, time: '18:00', days: [1, 2, 3, 4, 5] },
};

export interface RepoSnapshot {
  project: string;
  branch: string;
  uncommitted: number;
  /** Commits not pushed to the upstream branch (null = no upstream). */
  unpushed: number | null;
  stashes: Array<{ ref: string; days: number; message: string }>;
}

export interface DailyFacts {
  since: string;
  until: string;
  /** "yesterday", "Friday", or "today". */
  periodLabel: string;
  commits: Array<{ project: string; hash: string; subject: string }>;
  tasksDone: string[];
  tasksFailed: string[];
  shortcutRuns: Array<{ name: string; status: string; auto: boolean }>;
  conversations: string[];
  claudeCode: Array<{ project: string; sessions: number }>;
  challenges: Array<{ emoji: string; title: string; state: 'done' | 'failed' | 'skipped' | 'pending' }>;
  repos: RepoSnapshot[];
  /** What the user said should come first (from the last wrap-up). */
  plannedFirst: string | null;
}

export interface DailyReport {
  id: string;
  kind: DailyKind;
  /** YYYY-MM-DD it was written for. */
  day: string;
  content: string;
  facts: DailyFacts;
  /** Claude wrote it (otherwise FRIDAY's own summary of the facts). */
  ai: boolean;
  /** Wrap-up only: the answer to "What's first tomorrow?". */
  tomorrow: string | null;
  createdAt: string;
}

/** Stashes older than this are called out as possibly forgotten. */
export const OLD_STASH_DAYS = 3;
