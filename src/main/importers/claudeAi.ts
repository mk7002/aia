import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FridayError } from '../core/errors';
import { redact } from '../core/redact';
import { runProcess } from '../tools/processRunner';
import { iso, MAX_MESSAGE_CHARS, safeSegment, type ImportBundle, type ImportedConversation, type ImportedDoc } from './types';

type Json = Record<string, unknown>;
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Json[]) : []);
const MAX_JSON_BYTES = 1024 * 1024 * 1024;

/** Message text from either `text` or a `content` block list; attachments' extracted text is appended. */
function messageText(m: Json): string {
  let text = typeof m.text === 'string' ? m.text : '';
  if (!text.trim()) {
    text = arr(m.content)
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => String(b.text))
      .join('\n');
  }
  for (const a of arr(m.attachments)) {
    if (typeof a.extracted_content === 'string' && a.extracted_content.trim()) text += `\n\n[Attachment ${String(a.file_name ?? '')}]\n${a.extracted_content}`;
  }
  return text.trim();
}

/** Parse claude.ai's conversations.json (array of conversations with chat_messages). */
export function parseClaudeAiConversations(raw: unknown): { conversations: ImportedConversation[]; skipped: number } {
  const list = Array.isArray(raw) ? (raw as Json[]) : arr((raw as Json)?.conversations);
  const conversations: ImportedConversation[] = [];
  let skipped = 0;
  for (const c of list) {
    const id = typeof c.uuid === 'string' ? c.uuid : typeof c.id === 'string' ? c.id : null;
    const created = iso(c.created_at, new Date(0).toISOString());
    const messages = arr(c.chat_messages ?? c.messages)
      .map((m) => {
        const sender = String(m.sender ?? m.role ?? '');
        const role: 'user' | 'assistant' | null = sender === 'human' || sender === 'user' ? 'user' : sender === 'assistant' ? 'assistant' : null;
        const text = messageText(m);
        return role && text ? { role, text: redact(text).slice(0, MAX_MESSAGE_CHARS), createdAt: iso(m.created_at, created) } : null;
      })
      .filter((m): m is NonNullable<typeof m> => !!m);
    if (!id || !messages.length) {
      skipped++;
      continue;
    }
    const title = (typeof c.name === 'string' && c.name.trim()) || messages[0]!.text.split('\n')[0]!.slice(0, 70) || 'Imported conversation';
    conversations.push({ externalId: id, title: title.slice(0, 200), createdAt: created, updatedAt: iso(c.updated_at, messages.at(-1)!.createdAt), messages });
  }
  return { conversations, skipped };
}

/** claude.ai Projects: description, custom instructions and knowledge documents become knowledge notes. */
export function parseClaudeAiProjects(raw: unknown): ImportedDoc[] {
  const docs: ImportedDoc[] = [];
  for (const p of arr(raw)) {
    const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'Untitled project';
    const dir = `claude-ai/projects/${safeSegment(name)}`;
    const parts = [`# ${name}`, '', '_Imported from a Claude.ai Project._', ''];
    if (typeof p.description === 'string' && p.description.trim()) parts.push('## Description', '', p.description.trim(), '');
    if (typeof p.prompt_template === 'string' && p.prompt_template.trim()) parts.push('## Project instructions', '', p.prompt_template.trim(), '');
    const projectDocs = arr(p.docs);
    if (projectDocs.length) parts.push('## Knowledge documents', '', ...projectDocs.map((d) => `- ${String(d.filename ?? 'document')}`), '');
    docs.push({ relPath: `${dir}/README.md`, title: name, content: redact(parts.join('\n')) });
    for (const d of projectDocs) {
      if (typeof d.content !== 'string' || !d.content.trim()) continue;
      const file = safeSegment(String(d.filename ?? 'document')).replace(/\.(md|markdown|txt)$/i, '');
      docs.push({ relPath: `${dir}/${file}.md`, title: String(d.filename ?? file), content: redact(`# ${String(d.filename ?? file)}\n\n_From the Claude.ai Project “${name}”._\n\n${d.content}`) });
    }
  }
  return docs;
}

async function readJson(file: string): Promise<unknown | null> {
  try {
    const st = await fs.stat(file);
    if (st.size > MAX_JSON_BYTES) throw new FridayError('validation', `${path.basename(file)} is too large to import (${Math.round(st.size / 1e6)} MB).`);
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err instanceof FridayError) throw err;
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new FridayError('validation', `${path.basename(file)} is not valid JSON: ${(err as Error).message}`);
  }
}

/**
 * Load a claude.ai data export: the .zip from Settings → Privacy → Export data,
 * the unzipped folder, or conversations.json directly.
 */
export async function loadClaudeAiExport(input: string): Promise<ImportBundle> {
  const warnings: string[] = [];
  let dir = input;
  let cleanup: string | null = null;
  const st = await fs.stat(input).catch(() => null);
  if (!st) throw new FridayError('not_found', 'The selected export was not found.');
  try {
    if (st.isFile() && /\.zip$/i.test(input)) {
      cleanup = await fs.mkdtemp(path.join(os.tmpdir(), 'friday-claudeai-'));
      // Only the JSON files are extracted; unzip refuses paths that escape the target directory.
      const r = await runProcess('/usr/bin/unzip', ['-qq', '-o', input, '*.json', '-d', cleanup], { cwd: cleanup, timeoutMs: 300_000 });
      if (r.exitCode !== 0 && r.exitCode !== 11) throw new FridayError('validation', `Could not unzip the export: ${r.stderr.trim() || `exit ${r.exitCode}`}`);
      dir = cleanup;
    } else if (st.isFile()) {
      dir = path.dirname(input);
    }
    // Exports may nest everything in one top-level folder.
    let convFile = path.join(dir, 'conversations.json');
    if (!(await fs.stat(convFile).catch(() => null))) {
      for (const e of await fs.readdir(dir, { withFileTypes: true })) {
        if (e.isDirectory() && (await fs.stat(path.join(dir, e.name, 'conversations.json')).catch(() => null))) {
          dir = path.join(dir, e.name);
          convFile = path.join(dir, 'conversations.json');
          break;
        }
      }
    }
    if (st.isFile() && !/\.zip$/i.test(input)) convFile = input;
    const convRaw = await readJson(convFile);
    if (convRaw === null) throw new FridayError('validation', 'No conversations.json found. Choose the .zip that Claude emailed you, or its unzipped folder.');
    const { conversations, skipped } = parseClaudeAiConversations(convRaw);
    if (skipped) warnings.push(`${skipped} empty or unreadable conversation(s) were skipped.`);
    const projectsRaw = await readJson(path.join(dir, 'projects.json')).catch((e: Error) => (warnings.push(e.message), null));
    const docs = projectsRaw ? parseClaudeAiProjects(projectsRaw) : [];
    return { source: 'claude.ai', conversations, docs, warnings };
  } finally {
    if (cleanup) await fs.rm(cleanup, { recursive: true, force: true });
  }
}
