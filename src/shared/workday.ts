// Workday Intelligence: Slack + Google Calendar/Meet → tasks, briefings and search.

export type WorkSource = 'slack' | 'meet';
export type WorkTaskStatus = 'new' | 'in_progress' | 'waiting' | 'blocked' | 'completed' | 'cancelled';
export type WorkTaskReview = 'proposed' | 'confirmed' | 'dismissed';
export type WorkTaskKind = 'task' | 'request' | 'commitment' | 'followup';
export type WorkPriority = 'high' | 'normal' | 'low';
/** explicit = someone clearly assigned it to you; inferred = it reads like your responsibility. */
export type Assignment = 'explicit' | 'inferred';
export type WorkItemKind = 'decision' | 'blocker' | 'dependency' | 'question' | 'discussion';
export type WorkTaskFlag = 'deadline_conflict' | 'maybe_done' | 'reassigned';

export const STATUS_LABEL: Record<WorkTaskStatus, string> = {
  new: 'New',
  in_progress: 'In progress',
  waiting: 'Waiting for response',
  blocked: 'Blocked',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

/** A verbatim excerpt that supports a task or item, with a link back to it. */
export interface Evidence {
  sourceType: WorkSource;
  /** work_messages.id or work_meetings.id */
  sourceId: string;
  quote: string;
  /** Slack permalink or Calendar event link. */
  url: string | null;
  speaker: string | null;
  at: string;
  /** Slack: channel name; Meet: meeting title. */
  where: string;
  /** Meet: transcript position, e.g. "00:12:31". */
  position?: string | null;
}

export interface WorkTask {
  id: string;
  kind: WorkTaskKind;
  title: string;
  description: string;
  assignee: string | null;
  assigner: string | null;
  assignment: Assignment;
  sourceType: WorkSource;
  sourceUrl: string | null;
  evidence: Evidence[];
  deadline: string | null;
  deadlineText: string | null;
  priority: WorkPriority;
  status: WorkTaskStatus;
  review: WorkTaskReview;
  confidence: number;
  flags: WorkTaskFlag[];
  /** Other deadlines mentioned for the same task (when they disagree). */
  related: Array<{ sourceId: string; deadline: string | null; deadlineText: string | null }>;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface WorkItem {
  id: string;
  kind: WorkItemKind;
  title: string;
  detail: string;
  sourceType: WorkSource;
  evidence: Evidence[];
  relatedTask: string | null;
  createdAt: string;
}

export interface WorkMessage {
  id: string;
  channelId: string;
  channelName: string;
  channelType: 'channel' | 'private' | 'dm' | 'group_dm';
  threadTs: string | null;
  ts: string;
  userId: string | null;
  userName: string | null;
  permalink: string | null;
  /** Decrypted for the UI only on request. */
  text: string;
  mentionsMe: boolean;
  fromMe: boolean;
  replyCount: number;
  sentAt: string;
}

export type TranscriptStatus = 'available' | 'unavailable' | 'not_meet' | 'pending' | 'error';

export interface MeetingAnalysis {
  points: Array<{ text: string; evidence: Evidence[] }>;
  decisions: Array<{ text: string; evidence: Evidence[] }>;
  questions: Array<{ text: string; evidence: Evidence[] }>;
}

export interface WorkMeeting {
  id: string;
  title: string;
  startAt: string;
  endAt: string | null;
  organizer: string | null;
  participants: string[];
  htmlLink: string | null;
  meetCode: string | null;
  transcriptStatus: TranscriptStatus;
  analysis: MeetingAnalysis | null;
  analyzedAt: string | null;
  /** Tasks extracted from this meeting. */
  taskIds: string[];
}

export interface ConnectionStatus {
  slack: { connected: boolean; team: string | null; user: string | null; lastSyncAt: string | null; error: string | null; scopes: string[] };
  google: { connected: boolean; email: string | null; clientConfigured: boolean; lastSyncAt: string | null; error: string | null; scopes: string[] };
  syncing: boolean;
  /** Messages/meetings waiting for extraction (needs a model connection). */
  pendingExtraction: number;
}

export interface Briefing {
  date: string;
  top: WorkTask[];
  overdue: WorkTask[];
  dueToday: WorkTask[];
  upcoming: WorkTask[];
  meetingsToday: WorkMeeting[];
  meetingSummaries: WorkMeeting[];
  fromMeetings: WorkTask[];
  importantSlack: WorkItem[];
  awaitingResponse: WorkTask[];
  blockers: WorkItem[];
  unfinishedYesterday: WorkTask[];
  needsReview: number;
  /** AI-written summary built only from the items above (null when no model is connected). */
  summary: string | null;
  summaryIsAi: boolean;
  generatedAt: string;
}

export interface EndOfDayReport {
  date: string;
  completed: WorkTask[];
  pending: WorkTask[];
  newCommitments: WorkTask[];
  summary: string | null;
  summaryIsAi: boolean;
}

export interface WorkSearchAnswer {
  question: string;
  interpreted: { since?: string; until?: string; person?: string; source?: WorkSource; intent: string };
  tasks: WorkTask[];
  items: WorkItem[];
  meetings: WorkMeeting[];
  messages: Array<Pick<WorkMessage, 'id' | 'channelName' | 'userName' | 'permalink' | 'sentAt'> & { snippet: string }>;
  /** Short AI answer citing [n] sources, or null. */
  answer: string | null;
  /** True when nothing supports an answer. */
  insufficient: boolean;
}

export interface WorkdaySettings {
  /** How far back the first sync reads. */
  lookbackDays: number;
  syncMinutes: number;
  /** Extract tasks with the selected model after each sync. */
  autoExtract: boolean;
  googleClientId: string;
  notify: { newTasks: boolean; deadlines: boolean; overdue: boolean; unanswered: boolean; changes: boolean; followups: boolean };
  quietHours: { enabled: boolean; start: string; end: string };
}
