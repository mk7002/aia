/**
 * Unsent chat text, per conversation, kept in this window's local storage so it survives moving
 * to another screen, another conversation, or a restart. Cleared when the message is sent.
 */
const KEY = 'friday:drafts';
const MAX = 50;

type Drafts = Record<string, { text: string; at: number }>;

let cache: Drafts | null = null;

function load(): Drafts {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(KEY);
    cache = raw ? (JSON.parse(raw) as Drafts) : {};
  } catch {
    cache = {};
  }
  return cache;
}

let timer: ReturnType<typeof setTimeout> | null = null;
function persist() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(flushDrafts, 300);
}

/** Write pending changes now (also runs before the window unloads). */
export function flushDrafts() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!cache) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* storage unavailable: drafts still last for this session */
  }
}
if (typeof window !== 'undefined') window.addEventListener('beforeunload', flushDrafts);

export function getDraft(conversationId: string): string {
  return load()[conversationId]?.text ?? '';
}

export function setDraft(conversationId: string, text: string) {
  const d = load();
  if (text.trim()) d[conversationId] = { text, at: Date.now() };
  else delete d[conversationId];
  const ids = Object.keys(d);
  if (ids.length > MAX) {
    for (const id of ids.sort((a, b) => d[a]!.at - d[b]!.at).slice(0, ids.length - MAX)) delete d[id];
  }
  persist();
}

/** Tests only. */
export function resetDrafts() {
  cache = null;
  if (timer) clearTimeout(timer);
  timer = null;
}
