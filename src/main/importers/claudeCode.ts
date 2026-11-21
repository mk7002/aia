import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { FridayError } from '../core/errors';
import { redact } from '../core/redact';
import { iso, MAX_MESSAGE_CHARS, safeSegment, type ImportBundle, type ImportedConversation, type ImportedDoc } from './types';

type Json = Record<string, unknown>;

/** Strip Claude Code's injected wrappers (system reminders, command echoes) from user text. */
export function cleanUserText(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|ide_[a-z_]+)>[\s\S]*?<\/\1>/g, '')
    .replace(/<\/?pasted_content[^>]*>/g, '')
    .trim();
}

function textBlocks(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Json[])
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => String(b.text))
    .join('\n');
}

/** Parse one session transcript (JSONL). Only the main thread's human/assistant text is kept. */
export async function parseClaudeCodeSession(file: string): Promise<ImportedConversation | null> {
  const rl = readline.createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  const messages: ImportedConversation['messages'] = [];
  let title: string | null = null;
  let sessionId = path.basename(file, '.jsonl');
  let cwd: string | null = null;
  for await (const line of rl) {
    if (!line.trim()) continue;
    let d: Json;
    try {
      d = JSON.parse(line) as Json;
    } catch {
      continue;
    }
    if (d.type === 'ai-title' && typeof d.aiTitle === 'string') title = d.aiTitle;
    if ((d.type !== 'user' && d.type !== 'assistant') || d.isSidechain || d.isMeta) continue;
    if (typeof d.sessionId === 'string') sessionId = d.sessionId;
    if (!cwd && typeof d.cwd === 'string') cwd = d.cwd;
    const msg = (d.message ?? {}) as Json;
    let text = textBlocks(msg.content);
    if (d.type === 'user') text = cleanUserText(text);
    if (!text.trim()) continue;
    const role = d.type === 'user' ? 'user' : 'assistant';
    const createdAt = iso(d.timestamp, new Date(0).toISOString());
    const prev = messages.at(-1);
    // Consecutive assistant text blocks of one turn are merged.
    if (prev && prev.role === role && role === 'assistant') prev.text = `${prev.text}\n\n${redact(text)}`.slice(0, MAX_MESSAGE_CHARS);
    else messages.push({ role, text: redact(text).slice(0, MAX_MESSAGE_CHARS), createdAt });
  }
  if (!messages.some((m) => m.role === 'user')) return null;
  const firstUser = messages.find((m) => m.role === 'user')!.text.split('\n')[0]!.slice(0, 70);
  const where = cwd ? ` · ${path.basename(cwd)}` : '';
  return {
    externalId: sessionId,
    title: `${title ?? firstUser}${where}`.slice(0, 200),
    createdAt: messages[0]!.createdAt,
    updatedAt: messages.at(-1)!.createdAt,
    messages,
  };
}

/**
 * Load Claude Code history from ~/.claude: per-project memory notes (memory/*.md),
 * the global CLAUDE.md, and session transcripts (projects/<project>/*.jsonl).
 */
export async function loadClaudeCode(root: string, opts: { transcripts?: boolean; fileFilter?: (file: string, mtimeMs: number) => boolean } = {}): Promise<ImportBundle> {
  const projectsDir = path.join(root, 'projects');
  const st = await fs.stat(projectsDir).catch(() => null);
  if (!st?.isDirectory()) throw new FridayError('validation', 'That folder is not a Claude Code data folder (no projects/ inside). Choose ~/.claude — press ⌘⇧. in the picker to show hidden folders.');
  const docs: ImportedDoc[] = [];
  const conversations: ImportedConversation[] = [];
  const warnings: string[] = [];
  const globalNotes = await fs.readFile(path.join(root, 'CLAUDE.md'), 'utf8').catch(() => null);
  if (globalNotes?.trim()) docs.push({ relPath: 'claude-code/CLAUDE.md', title: 'Claude Code global instructions', content: redact(`# Claude Code global instructions\n\n_Imported from ~/.claude/CLAUDE.md._\n\n${globalNotes}`) });

  for (const project of await fs.readdir(projectsDir, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const pdir = path.join(projectsDir, project.name);
    // Directory names encode the project path ("-Users-me-work-app" → "app").
    const label = safeSegment(project.name.split('-').filter(Boolean).slice(-2).join('-'));
    const memDir = path.join(pdir, 'memory');
    for (const f of (await fs.readdir(memDir).catch(() => [] as string[])).filter((n) => n.endsWith('.md'))) {
      const content = await fs.readFile(path.join(memDir, f), 'utf8').catch(() => '');
      if (!content.trim()) continue;
      docs.push({ relPath: `claude-code/${label}/${safeSegment(f.replace(/\.md$/, ''))}.md`, title: f, content: redact(`${content.trimEnd()}\n\n_Imported from Claude Code memory (${project.name}/memory/${f})._\n`) });
    }
    if (opts.transcripts === false) continue;
    for (const f of (await fs.readdir(pdir)).filter((n) => n.endsWith('.jsonl'))) {
      const file = path.join(pdir, f);
      if (opts.fileFilter) {
        const fst = await fs.stat(file).catch(() => null);
        if (!fst || !opts.fileFilter(file, fst.mtimeMs)) continue;
      }
      try {
        const conv = await parseClaudeCodeSession(file);
        if (conv) conversations.push(conv);
      } catch (err) {
        warnings.push(`Skipped ${f}: ${(err as Error).message}`);
      }
    }
  }
  return { source: 'claude-code', conversations, docs, warnings };
}
