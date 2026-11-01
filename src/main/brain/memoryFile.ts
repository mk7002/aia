// Pure parsing/serialization of memory-bearing Markdown files.
// Format: sections ("## Heading") containing bullets ("- text <!-- mem:ID -->").

import type { MemoryKind } from '@shared/types';

export interface ParsedEntry {
  id: string | null;
  text: string;
  section: string;
  line: number;
}

export interface ParsedMemoryFile {
  entries: ParsedEntry[];
  sections: string[];
}

const MARKER_RE = /\s*<!--\s*mem:([A-Za-z0-9]+)\s*-->\s*$/;
const BULLET_RE = /^\s*[-*]\s+(.*)$/;
const SECTION_RE = /^##\s+(.+?)\s*$/;

export function parseMemoryFile(content: string): ParsedMemoryFile {
  const lines = content.split(/\r?\n/);
  const entries: ParsedEntry[] = [];
  const sections: string[] = [];
  let section = '';
  let inFence = false;
  lines.forEach((raw, i) => {
    if (/^\s*```/.test(raw)) inFence = !inFence;
    if (inFence) return;
    const s = SECTION_RE.exec(raw);
    if (s) {
      section = s[1]!;
      sections.push(section);
      return;
    }
    if (!section) return;
    const b = BULLET_RE.exec(raw);
    if (!b) return;
    let text = b[1]!;
    const marker = MARKER_RE.exec(text);
    const id = marker ? marker[1]! : null;
    if (marker) text = text.slice(0, marker.index);
    text = text.trim();
    if (text) entries.push({ id, text, section, line: i });
  });
  return { entries, sections };
}

export const formatEntry = (text: string, id: string): string => `- ${sanitizeEntryText(text)} <!-- mem:${id} -->`;

/** Memory entries are single-line; strip newlines and marker look-alikes. */
export function sanitizeEntryText(text: string): string {
  return text.replace(/<!--|-->/g, '').replace(/\s*\n+\s*/g, ' ').trim();
}

/** Add ids to bullets that lack them. Returns new content and the ids assigned by line. */
export function assignMissingIds(content: string, makeId: () => string): { content: string; changed: boolean } {
  const parsed = parseMemoryFile(content);
  const missing = parsed.entries.filter((e) => !e.id);
  if (!missing.length) return { content, changed: false };
  const lines = content.split(/\r?\n/);
  for (const e of missing) lines[e.line] = formatEntry(e.text, makeId());
  return { content: lines.join('\n'), changed: true };
}

/** Insert a bullet at the end of a section, creating the section if needed. */
export function insertEntry(content: string, section: string, text: string, id: string): string {
  const lines = content.split(/\r?\n/);
  const headingIdx = lines.findIndex((l) => SECTION_RE.exec(l)?.[1]?.toLowerCase() === section.toLowerCase());
  const bullet = formatEntry(text, id);
  if (headingIdx === -1) {
    while (lines.length && lines[lines.length - 1]!.trim() === '') lines.pop();
    lines.push('', `## ${section}`, '', bullet, '');
    return lines.join('\n');
  }
  // Find the end of this section (next heading or EOF), then insert after the last non-empty line.
  let end = lines.length;
  for (let i = headingIdx + 1; i < lines.length; i++) {
    if (/^#{1,2}\s+/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  let insertAt = end;
  while (insertAt > headingIdx + 1 && lines[insertAt - 1]!.trim() === '') insertAt--;
  const needsBlankBefore = insertAt === headingIdx + 1;
  const toInsert = needsBlankBefore ? ['', bullet] : [bullet];
  lines.splice(insertAt, 0, ...toInsert);
  // Keep a blank line before the next heading.
  const after = insertAt + toInsert.length;
  if (after < lines.length && lines[after]!.trim() !== '') lines.splice(after, 0, '');
  return lines.join('\n');
}

export function replaceEntry(content: string, id: string, text: string): { content: string; found: boolean } {
  const lines = content.split(/\r?\n/);
  const parsed = parseMemoryFile(content);
  const e = parsed.entries.find((x) => x.id === id);
  if (!e) return { content, found: false };
  lines[e.line] = formatEntry(text, id);
  return { content: lines.join('\n'), found: true };
}

export function removeEntry(content: string, id: string): { content: string; found: boolean } {
  const lines = content.split(/\r?\n/);
  const parsed = parseMemoryFile(content);
  const e = parsed.entries.find((x) => x.id === id);
  if (!e) return { content, found: false };
  lines.splice(e.line, 1);
  return { content: lines.join('\n'), found: true };
}

// ---------------------------------------------------------------- kinds ↔ sections

const KIND_SECTIONS: Record<MemoryKind, string> = {
  preference: 'Preferences',
  convention: 'Conventions',
  decision: 'Decisions',
  command: 'Commands',
  fact: 'Facts',
  context: 'Context',
};

export const sectionForKind = (kind: MemoryKind): string => KIND_SECTIONS[kind];

export function kindForSection(section: string): MemoryKind {
  const s = section.toLowerCase();
  if (s.includes('prefer')) return 'preference';
  if (s.includes('convention')) return 'convention';
  if (s.includes('decision')) return 'decision';
  if (s.includes('command')) return 'command';
  if (s.includes('fact') || s.includes('known issue') || s.includes('discover') || s.includes('dependenc')) return 'fact';
  return 'context';
}

// ---------------------------------------------------------------- similarity

const SIM_STOP = new Set('a an and are as at be by for from i in is it of on or the to use uses using with we you my our prefer prefers always never should'.split(' '));

export function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length > 1 && !SIM_STOP.has(t)),
  );
}

/** Jaccard similarity of significant tokens. */
export function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

// ---------------------------------------------------------------- markdown chunking for search

export interface Chunk {
  title: string;
  content: string;
}

/** Split Markdown into heading-delimited chunks no longer than maxChars. */
export function chunkMarkdown(content: string, fallbackTitle: string, maxChars = 1500): Chunk[] {
  const chunks: Chunk[] = [];
  let title = fallbackTitle;
  let buf: string[] = [];
  const flush = () => {
    const text = buf.join('\n').trim();
    buf = [];
    if (!text) return;
    for (let i = 0; i < text.length; i += maxChars) chunks.push({ title, content: text.slice(i, i + maxChars) });
  };
  for (const line of content.split(/\r?\n/)) {
    const h = /^#{1,3}\s+(.+)$/.exec(line);
    if (h) {
      flush();
      title = `${fallbackTitle} › ${h[1]!.trim()}`;
      continue;
    }
    buf.push(line.replace(MARKER_RE, ''));
  }
  flush();
  return chunks;
}
