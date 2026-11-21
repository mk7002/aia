export interface ImportedMessage {
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
}

export interface ImportedConversation {
  externalId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ImportedMessage[];
}

/** A note that becomes a Markdown file under brain/knowledge/imported/… */
export interface ImportedDoc {
  /** Path relative to brain/knowledge/imported/ (sanitised). */
  relPath: string;
  title: string;
  content: string;
}

export interface ImportBundle {
  source: 'claude.ai' | 'claude-code';
  conversations: ImportedConversation[];
  docs: ImportedDoc[];
  warnings: string[];
}

export const MAX_MESSAGE_CHARS = 40_000;

export function safeSegment(s: string): string {
  return s.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'untitled';
}

export function iso(v: unknown, fallback: string): string {
  const d = typeof v === 'string' || typeof v === 'number' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : fallback;
}
