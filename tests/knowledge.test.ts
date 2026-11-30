import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { KgEntity, RelationType } from '../src/shared/knowledge';
import { LATEST_SCHEMA_VERSION } from '../src/main/db/migrations';
import { extractImports, extractSymbols } from '../src/main/knowledge/indexer';
import { detectIntent, parseTimeRange } from '../src/main/knowledge/retrieval';
import { createTestApp, toolContext, type TestApp } from './helpers/app';
import { createFakeFetch, scriptedMessages, sseEvents, sseResponse } from './helpers/fakeAnthropic';

let t: TestApp;
afterEach(async () => {
  await t?.cleanup();
});

const DAY = 86_400_000;
const isoDaysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

function git(dir: string, date: string, ...args: string[]) {
  execFileSync('git', args, {
    cwd: dir,
    env: { ...process.env, GIT_AUTHOR_NAME: 'Asha', GIT_AUTHOR_EMAIL: 'asha@x.dev', GIT_COMMITTER_NAME: 'Asha', GIT_COMMITTER_EMAIL: 'asha@x.dev', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
}
const put = (root: string, rel: string, content: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), content);
};

/** A project with real git history, tasks, a conversation, a decision, a skill run and an engineering finding — plus a second project. */
async function fixture(app: TestApp['app']) {
  const dir = path.join(app.workspaceDir(), 'inbox-app');
  put(dir, 'src/inbox/InboxAdapter.ts', "import { parse } from './message';\nexport class InboxAdapter {\n  render() {}\n}\nexport function loadInbox() {\n  return parse('x');\n}\n");
  put(dir, 'src/inbox/message.ts', 'export interface Message { id: string }\nexport const parse = (s: string) => s;\n');
  put(dir, 'android/app/src/main/java/com/x/NotificationHandler.kt', 'class NotificationHandler {\n    fun onMessage(payload: String) {}\n}\n');
  put(dir, '.env', 'API_KEY=sk-ant-api03-supersecretvalue0000000000000000');
  put(dir, 'README.md', '# Inbox app\n');
  git(dir, isoDaysAgo(40), 'init', '-q', '-b', 'main');
  git(dir, isoDaysAgo(40), 'add', 'src', 'android', 'README.md');
  git(dir, isoDaysAgo(40), 'commit', '-qm', 'Add inbox support', '-m', 'Inbox screen with adapter.\nSecond line of the body.');
  put(dir, 'android/app/src/main/java/com/x/NotificationHandler.kt', 'class NotificationHandler {\n    fun onMessage(payload: String?) { if (payload == null) return }\n}\n');
  git(dir, isoDaysAgo(3), 'commit', '-qam', 'fix: notification crash when payload is empty');
  const project = await app.projects.addExisting(dir);
  const abs = (rel: string) => path.join(project.path, rel);

  const conv = app.conversations.create('Implement inbox support', project.id);
  const task = app.tasks.create({ title: 'Implement inbox support', description: 'Add the inbox screen and adapter', conversationId: conv.id, projectId: project.id });
  app.tasks.recordFileChange(task.id, abs('src/inbox/InboxAdapter.ts'), 'modified', '+20 -2');
  app.tasks.recordFileChange(task.id, abs('src/inbox/message.ts'), 'created');
  app.tasks.update(task.id, { status: 'completed' });
  app.skills.recordRun('friday-mode', task.id, 'loaded', null);

  const decision = await app.memory.save('Handle Android notifications in NotificationHandler instead of the activity, because the activity can be destroyed', 'decision', { projectId: project.id });

  // Engineering session with a review finding, resumed once (two tasks).
  const t2 = app.tasks.create({ title: 'Inbox follow-up', description: 'continue', conversationId: conv.id, projectId: project.id });
  const s = app.engineering.attach(task.id, { title: 'Inbox', conversationId: conv.id, projectId: project.id });
  app.engineering.addFindings(s.id, [{ source: 'reviewer', severity: 'high', title: 'InboxAdapter crashes on an empty message list', file: 'src/inbox/InboxAdapter.ts', line: 3, detail: 'render() indexes [0] without checking' }]);
  app.engineering.taskFinished(task.id, 'completed');
  app.engineering.attach(t2.id, { title: 'Inbox', conversationId: conv.id, projectId: project.id, sessionId: s.id });

  // Another project, whose records must never leak into inbox-app queries.
  const other = path.join(app.workspaceDir(), 'billing');
  put(other, 'src/store.ts', 'export const store = 1;\n');
  const billing = await app.projects.addExisting(other);
  await app.memory.save('Use Redux for state management in the inbox of billing', 'decision', { projectId: billing.id });

  const report = await app.knowledge.index();
  return { project, billing, task, t2, conv, decision, report, abs };
}

const edgesFrom = (app: TestApp['app'], e: KgEntity, type: RelationType) =>
  app.knowledge.store
    .edgesOf(e.id)
    .filter((x) => x.type === type && x.fromId === e.id)
    .map((x) => app.knowledge.store.getEntity(x.toId)!);

describe('Knowledge graph — schema and compatibility', () => {
  it('migrates to v11 and leaves existing memories untouched', async () => {
    t = await createTestApp();
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(11);
    const tables = (t.app.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table')").all() as Array<{ name: string }>).map((r) => r.name);
    for (const name of ['kg_entities', 'kg_edges', 'kg_versions', 'work_messages', 'work_meetings', 'work_tasks', 'work_items']) expect(tables).toContain(name);
    const before = await t.app.memory.save('I prefer pnpm', 'preference');
    const memoryFile = readFileSync(path.join(t.app.paths.brain, 'MEMORY.md'), 'utf8');
    await fixture(t.app);
    await t.app.knowledge.consolidate();
    expect(t.app.memory.get(before.entry.id).content).toBe('I prefer pnpm');
    expect(readFileSync(path.join(t.app.paths.brain, 'MEMORY.md'), 'utf8')).toContain(memoryFile.trim().split('\n').at(-1)!);
    expect(t.app.memory.count()).toBe(3); // the preference + two decisions; nothing added by the graph
  });
});

describe('Knowledge graph — deterministic indexing', () => {
  it('extracts symbols and imports in several languages', () => {
    expect(extractSymbols('a.ts', 'export class A {}\nexport async function load() {}\nexport const parse = (s) => s;\nconst x = 1;').map((s) => `${s.kind}:${s.name}`)).toEqual(['class:A', 'function:load', 'function:parse']);
    expect(extractSymbols('H.kt', 'data class User(val id: String)\nprivate suspend fun fetch() {}\nobject Api').map((s) => s.name)).toEqual(['User', 'fetch', 'Api']);
    expect(extractSymbols('V.swift', 'struct LoginView {}\n  public func submit() {}').map((s) => s.name)).toEqual(['LoginView', 'submit']);
    expect(extractSymbols('m.py', 'class Repo:\n    def inner(self): pass\ndef main():\n    pass').map((s) => s.name)).toEqual(['Repo', 'main']);
    const files = new Set(['src/a.ts', 'src/b.ts', 'src/lib/index.ts', 'lib/models/user.dart', 'lib/main.dart', 'pkg/__init__.py', 'pkg/util.py', 'pkg/sub/mod.py']);
    expect(extractImports('src/a.ts', "import { b } from './b';\nimport x from './lib';\nimport r from 'react';\nconst c = require('../src/b');", files).sort()).toEqual(['src/b.ts', 'src/lib/index.ts']);
    expect(extractImports('lib/main.dart', "import 'package:myapp/models/user.dart';\nimport 'package:flutter/material.dart';", files, 'myapp')).toEqual(['lib/models/user.dart']);
    expect(extractImports('pkg/sub/mod.py', 'from ..util import x\nfrom . import y', files)).toEqual(['pkg/util.py']);
  });

  it('builds entities and relationships with provenance, sources and confidence; secrets are skipped; re-running is idempotent', async () => {
    t = await createTestApp();
    const f = await fixture(t.app);
    const kg = t.app.knowledge.store;
    const project = kg.findByKey('project', f.project.id)!;
    expect(project).toMatchObject({ provenance: 'derived', confidence: 1, sources: [{ type: 'project', ref: f.project.id }] });

    const files = edgesFrom(t.app, project, 'PROJECT_CONTAINS_FILE').map((e) => e.name).sort();
    expect(files).toContain('src/inbox/InboxAdapter.ts');
    expect(files).not.toContain('.env'); // never indexed
    const adapter = kg.findByKey('file', f.abs('src/inbox/InboxAdapter.ts'))!;
    expect(edgesFrom(t.app, adapter, 'FILE_REFERENCES_FILE').map((e) => e.name)).toEqual(['src/inbox/message.ts']);
    expect(edgesFrom(t.app, adapter, 'FILE_DEFINES_SYMBOL').map((e) => `${e.type}:${e.name}`).sort()).toEqual(['class:InboxAdapter', 'function:loadInbox']);

    const fixCommit = kg.listEntities({ types: ['commit'], projectId: f.project.id }).find((c) => c.name.startsWith('fix:'))!;
    expect(fixCommit.sources[0]).toMatchObject({ type: 'commit', context: f.project.path });
    expect(edgesFrom(t.app, fixCommit, 'COMMIT_MODIFIES_FILE').map((e) => e.name)).toEqual(['android/app/src/main/java/com/x/NotificationHandler.kt']);
    const addCommit = kg.listEntities({ types: ['commit'], projectId: f.project.id }).find((c) => c.name === 'Add inbox support')!;
    expect(addCommit.summary).toContain('Second line of the body.'); // multi-line bodies don't break parsing
    expect(edgesFrom(t.app, addCommit, 'COMMIT_MODIFIES_FILE')).toHaveLength(4);
    const bug = kg.listEntities({ types: ['bug'] })[0]!;
    expect(bug).toMatchObject({ name: 'notification crash when payload is empty', provenance: 'inferred', confidence: 0.6 });
    expect(edgesFrom(t.app, bug, 'BUG_FIXED_BY_COMMIT').map((e) => e.id)).toEqual([fixCommit.id]);

    const task = kg.findByKey('task', f.task.id)!;
    expect(edgesFrom(t.app, task, 'TASK_BELONGS_TO_PROJECT').map((e) => e.id)).toEqual([project.id]);
    expect(edgesFrom(t.app, task, 'TASK_MODIFIES_FILE').map((e) => e.name).sort()).toEqual(['src/inbox/InboxAdapter.ts', 'src/inbox/message.ts']);
    const t2 = kg.findByKey('task', f.t2.id)!;
    expect(edgesFrom(t.app, t2, 'TASK_DEPENDS_ON_TASK').map((e) => e.id)).toEqual([task.id]);
    expect(edgesFrom(t.app, kg.findByKey('skill', 'friday-mode')!, 'SKILL_USED_IN_TASK').map((e) => e.id)).toEqual([task.id]);
    expect(edgesFrom(t.app, kg.findByKey('conversation', f.conv.id)!, 'CONVERSATION_DISCUSSES_PROJECT').map((e) => e.id)).toEqual([project.id]);
    const decision = kg.findByKey('decision', `memory:${f.decision.entry.id}`)!;
    expect(decision).toMatchObject({ category: 'decision', provenance: 'derived', sources: [{ type: 'memory', ref: f.decision.entry.id }] });
    expect(edgesFrom(t.app, decision, 'DECISION_AFFECTS_PROJECT').map((e) => e.id)).toEqual([project.id]);
    const finding = kg.listEntities({ types: ['knowledge'], categories: ['problem'] })[0]!;
    expect(finding).toMatchObject({ name: 'InboxAdapter crashes on an empty message list', provenance: 'agent' });
    expect(edgesFrom(t.app, finding, 'KNOWLEDGE_ABOUT').map((e) => e.id)).toEqual([adapter.id]);

    const counts = JSON.stringify(t.app.knowledge.stats().entities);
    const edges = t.app.knowledge.stats().edges;
    await t.app.knowledge.index();
    expect(JSON.stringify(t.app.knowledge.stats().entities)).toBe(counts);
    expect(t.app.knowledge.stats().edges).toBe(edges);
  });

  it('archives files that left the project, and never indexes projects outside authorized folders', async () => {
    t = await createTestApp();
    const f = await fixture(t.app);
    renameSync(f.abs('README.md'), f.abs('NOTES.md'));
    await t.app.projects.reindex(f.project.id);
    await t.app.knowledge.index();
    expect(t.app.knowledge.store.findByKey('file', f.abs('README.md'))!.status).toBe('archived');
    expect(t.app.knowledge.store.findByKey('file', f.abs('NOTES.md'))!.status).toBe('active');

    // Remove the folder's authorization: its files stop being re-indexed (and nothing new is read).
    await t.app.settings.update({ workspace: { authorizedDirectories: [] } });
    (t.app.pathGuard as unknown as { roots: string[] }).roots = [];
    put(f.project.path, 'src/new.ts', 'export const n = 1;');
    await t.app.projects.reindex(f.project.id).catch(() => undefined);
    await t.app.knowledge.index();
    expect(t.app.knowledge.store.findByKey('file', f.abs('src/new.ts'))).toBeNull();
  });
});

describe('Knowledge records — deduplication and extraction', () => {
  it('merges near-duplicates, never merges decisions, links solutions to problems and files', async () => {
    t = await createTestApp();
    const f = await fixture(t.app);
    const k = t.app.knowledge;
    const src = [{ type: 'task' as const, ref: f.task.id }];
    const a = k.record({ category: 'problem', title: 'Gradle build fails with OutOfMemoryError on CI', detail: 'Daemon heap too small', projectId: f.project.id, confidence: 0.8, provenance: 'agent', sources: src });
    const b = k.record({ category: 'problem', title: 'Gradle build fails with OutOfMemoryError on CI', detail: 'Daemon heap too small again', projectId: f.project.id, confidence: 0.9, provenance: 'extracted', sources: [{ type: 'conversation', ref: f.conv.id }] });
    expect(b.merged).toBe(true);
    expect(b.entity.id).toBe(a.entity.id);
    expect(b.entity.props.seen).toBe(2);
    expect(b.entity.confidence).toBe(0.9);
    expect(b.entity.sources.map((s) => s.type)).toEqual(['task', 'conversation']);
    expect(k.versions(a.entity.id)[0]!.reason).toBe('merge');

    const d1 = k.record({ category: 'decision', title: 'Use WorkManager for background sync in the inbox', projectId: f.project.id, confidence: 0.9, provenance: 'agent', sources: src, features: ['inbox support'], files: ['src/inbox/InboxAdapter.ts'] });
    const d2 = k.record({ category: 'decision', title: 'Use WorkManager for background sync in the inbox', detail: 'restated', projectId: f.project.id, confidence: 0.9, provenance: 'extracted', sources: src });
    expect(d2.merged).toBe(false); // decisions are never merged automatically
    expect(k.get(d2.entity.id).flags).toContain('duplicate');
    expect(k.get(d1.entity.id).flags).toContain('duplicate');
    expect(edgesFrom(t.app, d1.entity, 'DECISION_AFFECTS_FEATURE').map((e) => e.name)).toEqual(['inbox support']);
    expect(edgesFrom(t.app, d1.entity, 'DECISION_AFFECTS_FILE').map((e) => e.name)).toEqual(['src/inbox/InboxAdapter.ts']);

    const sol = k.record({ category: 'solution', title: 'Raise org.gradle.jvmargs to -Xmx4g', projectId: f.project.id, confidence: 0.8, provenance: 'agent', sources: src, solves: 'Gradle build fails with OutOfMemoryError' });
    expect(edgesFrom(t.app, sol.entity, 'SOLUTION_FOR').map((e) => e.id)).toEqual([a.entity.id]);
    expect(edgesFrom(t.app, sol.entity, 'KNOWLEDGE_FROM').map((e) => e.type)).toEqual(['task']);
    // Secrets never land in a record.
    const leak = k.record({ category: 'fact', title: 'The staging key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789', projectId: f.project.id, confidence: 0.5, provenance: 'agent', sources: src });
    expect(leak.entity.name).not.toContain('abcdefghijklmnop');
  });

  it('extracts classified knowledge with the selected model, redacted, once per source', async () => {
    const { fetch, requests } = createFakeFetch(() =>
      sseResponse(
        sseEvents([
          {
            type: 'text',
            text: JSON.stringify({
              items: [
                { category: 'decision', title: 'Paginate the inbox 50 messages at a time', detail: 'Large inboxes froze the UI', confidence: 0.9, files: ['src/inbox/InboxAdapter.ts'], features: ['inbox support'] },
                { category: 'lesson', title: 'Test inbox rendering with an empty list', detail: '', confidence: 0.8, files: [], features: [] },
                { category: 'fact', title: 'Maybe the server is slow', detail: '', confidence: 0.2, files: [], features: [] },
              ],
            }),
          },
        ]),
      ),
    );
    t = await createTestApp({ fetch });
    const f = await fixture(t.app);
    t.app.conversations.addMessage({ conversationId: f.conv.id, role: 'user', text: 'Inbox freezes with 5k messages. My token is sk-ant-api03-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz', status: 'complete', taskId: null });
    const r = await t.app.knowledge.extract({ conversationId: f.conv.id });
    expect(r).toEqual({ recorded: 2, merged: 0, skipped: false }); // the 0.2-confidence guess is dropped
    expect(JSON.stringify(requests.at(-1)!.body)).not.toContain('zzzzzzzzzzzzzzzz');
    const recs = t.app.knowledge.list({ types: ['knowledge'], categories: ['decision', 'lesson'], projectId: f.project.id }).items;
    expect(recs.map((x) => [x.category, x.provenance, x.sources[0]?.ref])).toEqual(
      expect.arrayContaining([
        ['decision', 'extracted', f.conv.id],
        ['lesson', 'extracted', f.conv.id],
      ]),
    );
    expect(await t.app.knowledge.extract({ conversationId: f.conv.id })).toMatchObject({ skipped: true });
  });
});

describe('Universal retrieval', () => {
  it('parses time ranges and intents', () => {
    const now = new Date(2026, 10, 21, 15, 0);
    expect(parseTimeRange('what was done last month', now)).toEqual({ since: new Date(2026, 9, 1).toISOString(), until: new Date(2026, 10, 1).toISOString() });
    expect(parseTimeRange('commits in March', now)).toEqual({ since: new Date(2026, 2, 1).toISOString(), until: new Date(2026, 3, 1).toISOString() });
    expect(parseTimeRange('last 10 days', now).since).toBe(new Date(2026, 10, 11).toISOString());
    expect(parseTimeRange('no time here', now)).toEqual({});
    expect(detectIntent('Which files were modified when we implemented inbox support?')).toBe('files_modified');
    expect(detectIntent('Have we encountered this error before?')).toBe('error_seen');
    expect(detectIntent('What architectural decisions affect this module?')).toBe('decisions');
    expect(detectIntent('What work was completed on this project last month?')).toBe('work_done');
    expect(detectIntent('Why did we change notification handling in Android?')).toBe('why');
  });

  it('answers the example questions with cited records, and never crosses projects', async () => {
    t = await createTestApp();
    const f = await fixture(t.app);
    const k = t.app.knowledge;
    k.record({ category: 'problem', title: 'NullPointerException in NotificationHandler.onMessage when payload is empty', projectId: f.project.id, confidence: 0.9, provenance: 'agent', sources: [{ type: 'task', ref: f.task.id }] });

    const files = await k.query({ text: 'Which files were modified when we implemented inbox support?', projectId: f.project.id });
    expect(files.intent).toBe('files_modified');
    const fileNames = files.hits.filter((h) => h.entity.type === 'file').map((h) => h.entity.name);
    expect(fileNames).toEqual(expect.arrayContaining(['src/inbox/InboxAdapter.ts', 'src/inbox/message.ts']));
    expect(files.hits.find((h) => h.entity.name === 'src/inbox/message.ts')!.reasons.join()).toContain('graph via TASK_MODIFIES_FILE');

    const why = await k.query({ text: 'Why did we change notification handling in Android?', projectId: f.project.id });
    const top = why.hits.slice(0, 5).map((h) => h.entity.type);
    expect(top).toContain('decision');
    expect(why.hits.some((h) => h.entity.type === 'commit' && h.entity.name.includes('notification crash'))).toBe(true);
    expect(why.hits.find((h) => h.entity.type === 'decision')!.entity.sources[0]).toMatchObject({ type: 'memory', ref: f.decision.entry.id });

    const seen = await k.query({ text: 'Have we encountered this error before? NullPointerException in NotificationHandler', projectId: f.project.id });
    expect(seen.hits[0]!.entity.name).toContain('NullPointerException in NotificationHandler');

    const decisions = await k.query({ text: 'What architectural decisions affect the inbox?', projectId: f.project.id });
    expect(decisions.hits.every((h) => h.entity.projectId === f.project.id || h.entity.projectId === null)).toBe(true);
    expect(decisions.hits.map((h) => h.entity.name).join()).not.toContain('Redux'); // billing's decision stays in billing

    const work = await k.query({ text: 'What work was completed on this project in the last 7 days?', projectId: f.project.id });
    expect(work.intent).toBe('work_done');
    const workNames = work.hits.map((h) => h.entity.name);
    expect(workNames).toContain('fix: notification crash when payload is empty'); // 3 days ago
    expect(workNames).not.toContain('Add inbox support'); // 40 days ago

    // The project can be detected from the question itself.
    const byName = await k.query({ text: 'decisions about state in billing' });
    expect(byName.interpreted.projectName).toBe('billing');
    expect(byName.hits.map((h) => h.entity.name).join()).toContain('Redux');
    expect(byName.notes.join()).toContain('embeddings');
  });

  it('the knowledge_query and knowledge_record tools work for agents, scoped to the current project', async () => {
    t = await createTestApp();
    const f = await fixture(t.app);
    const ctx = toolContext(t.app, { projectId: f.project.id });
    const rec = await t.app.registry.execute('knowledge_record', { category: 'lesson', title: 'Always null-check notification payloads on Android', files: ['android/app/src/main/java/com/x/NotificationHandler.kt'] }, ctx, async () => true);
    expect(rec.isError).toBe(false);
    const q = await t.app.registry.execute('knowledge_query', { question: 'notification payload null check' }, ctx, async () => true);
    expect(q.content).toContain('Always null-check notification payloads');
    expect(q.content).toContain('[kg:');
    expect(q.content).toContain('agent');
    const other = await t.app.registry.execute('knowledge_query', { question: 'Redux state management' }, ctx, async () => true);
    expect(other.content).not.toContain('Redux for state'); // another project's decision
  });
});

describe('Consolidation, corrections and history', () => {
  it('merges duplicates, flags decision duplicates, conflicts, outdated and undocumented records, builds history, archives by retention', async () => {
    t = await createTestApp();
    const f = await fixture(t.app);
    const k = t.app.knowledge;
    const store = k.store;
    const src = [{ type: 'task' as const, ref: f.task.id }];
    // Two near-identical lessons recorded separately (bypassing record()'s live dedup by key).
    const l1 = store.upsertEntity({ type: 'knowledge', key: 'k:l1', name: 'Run the Android tests before releasing the inbox build', projectId: f.project.id, category: 'lesson', confidence: 0.7, provenance: 'extracted', sources: src });
    const l2 = store.upsertEntity({ type: 'knowledge', key: 'k:l2', name: 'Run the Android tests before releasing the inbox build', summary: '', projectId: f.project.id, category: 'lesson', confidence: 0.8, provenance: 'agent', sources: [{ type: 'conversation', ref: f.conv.id }] });
    // Conflicting decisions.
    const c1 = k.record({ category: 'decision', title: 'Use Redux for inbox state management', projectId: f.project.id, confidence: 0.9, provenance: 'agent', sources: src });
    const c2 = k.record({ category: 'decision', title: 'Stop using Redux for inbox state; use Zustand instead', projectId: f.project.id, confidence: 0.9, provenance: 'agent', sources: src });
    // Outdated: about a file that left the project.
    const old = k.record({ category: 'technical', title: 'README explains the release steps', projectId: f.project.id, confidence: 0.8, provenance: 'agent', sources: src, files: ['README.md'] });
    store.updateEntity(store.findByKey('file', f.abs('README.md'))!.id, { status: 'archived' });
    // Retention: an old, low-confidence, never-reused fact.
    const stale = store.upsertEntity({ type: 'knowledge', key: 'k:stale', name: 'The CI runner image is ubuntu-20', projectId: f.project.id, category: 'fact', confidence: 0.5, provenance: 'extracted', sources: src, observedAt: isoDaysAgo(400) });
    // A user's own record is never merged or archived.
    const mine = k.update(store.upsertEntity({ type: 'knowledge', key: 'k:mine', name: 'The CI runner image is ubuntu-20 too', projectId: f.project.id, category: 'fact', confidence: 0.5, provenance: 'extracted', sources: src, observedAt: isoDaysAgo(400) }).id, { summary: 'checked by me' });

    const r = await k.consolidate();
    expect(r.merged).toBe(1);
    expect(store.getEntity(l2.id)!.status).toBe('archived');
    expect(store.getEntity(l2.id)!.props.mergedInto).toBe(l1.id);
    expect(store.getEntity(l1.id)!.sources.map((s) => s.type)).toEqual(['task', 'conversation']);
    expect(k.versions(l2.id)[0]!.reason).toBe('merge');

    expect(k.get(c1.entity.id).flags).toContain('conflict');
    expect(k.get(c2.entity.id).flags).toContain('conflict');
    const conflict = store.edgesOf(c1.entity.id).find((e) => e.type === 'CONFLICTS_WITH')!;
    expect([conflict.fromId, conflict.toId].sort()).toEqual([c1.entity.id, c2.entity.id].sort());
    expect(k.get(old.entity.id).flags).toContain('outdated');
    expect(k.get(c1.entity.id).flags).toContain('undocumented'); // not in MEMORY.md / KNOWLEDGE.md
    expect(store.findByKey('decision', `memory:${f.decision.entry.id}`)!.flags).not.toContain('undocumented'); // it *is* MEMORY.md

    expect(store.getEntity(stale.id)!.status).toBe('archived');
    expect(store.getEntity(mine.id)!.status).toBe('active');
    const history = store.findByKey('history', `history:${f.project.id}`)!;
    expect(history.summary).toMatch(/\d{4}-\d{2}: .*commits/);

    // Dismissing a flag sticks across later passes.
    k.dismissFlag(c1.entity.id, 'undocumented');
    await k.consolidate();
    expect(k.get(c1.entity.id).flags).not.toContain('undocumented');
  });

  it('user edits, deletes and restores keep a full version history; deleted records are hidden, not lost', async () => {
    t = await createTestApp();
    const f = await fixture(t.app);
    const k = t.app.knowledge;
    const rec = k.record({ category: 'fact', title: 'The inbox API is paginated', projectId: f.project.id, confidence: 0.6, provenance: 'extracted', sources: [{ type: 'task', ref: f.task.id }] });
    const edited = k.update(rec.entity.id, { summary: 'Pages of 50, cursor-based', confidence: 1 });
    expect(edited).toMatchObject({ provenance: 'user', confidence: 1, summary: 'Pages of 50, cursor-based' });
    // An automatic pass can't overwrite the correction.
    k.record({ category: 'fact', title: 'The inbox API is paginated', detail: 'offset based', projectId: f.project.id, confidence: 0.9, provenance: 'extracted', sources: [{ type: 'conversation', ref: f.conv.id }] });
    expect(k.get(rec.entity.id).summary).toBe('Pages of 50, cursor-based');

    k.delete(rec.entity.id);
    expect(k.get(rec.entity.id).status).toBe('deleted');
    expect((await k.query({ text: 'inbox API paginated', projectId: f.project.id })).hits.some((h) => h.entity.id === rec.entity.id)).toBe(false);
    const versions = k.versions(rec.entity.id);
    expect(versions.map((v) => v.reason)).toEqual(['delete', 'edit']);
    expect(k.get(rec.entity.id).sources.map((s) => s.type)).toEqual(['task', 'conversation']); // the later source is still kept
    const restored = k.restore(versions[0]!.id);
    expect(restored.status).toBe('active');
    expect(restored.summary).toBe('Pages of 50, cursor-based');

    // Promote to MEMORY.md goes through the normal memory flow.
    const p = await k.promote(rec.entity.id);
    expect(t.app.memory.get(p.memoryId).content).toContain('The inbox API is paginated');
  });
});

describe('Proactive insights and Engineering Mode', () => {
  it('the briefing reports recurring problems and decision conflicts', async () => {
    t = await createTestApp();
    const f = await fixture(t.app);
    const k = t.app.knowledge;
    for (const [i, title] of ['Inbox crashes when the message list is empty', 'Inbox screen crashes on empty message list', 'Crash in inbox with an empty message list'].entries())
      k.store.upsertEntity({ type: 'knowledge', key: `k:p${i}`, name: title, projectId: f.project.id, category: 'problem', confidence: 0.8, provenance: 'agent', sources: [] });
    k.record({ category: 'decision', title: 'Use Redux for inbox state management', projectId: f.project.id, confidence: 0.9, provenance: 'agent', sources: [] });
    k.record({ category: 'decision', title: 'Stop using Redux for inbox state; use Zustand instead', projectId: f.project.id, confidence: 0.9, provenance: 'agent', sources: [] });
    await k.consolidate();
    const b = (await import('../src/main/jarvis/briefing')).generateBriefing;
    const items = (await b(t.app)).items;
    expect(items.find((i) => i.id.startsWith('kg-recurring'))?.title).toMatch(/Recurring problem: .*(Inbox|inbox)/);
    expect(items.find((i) => i.id === 'kg-conflicts')).toMatchObject({ link: { route: 'knowledge' } });
  });

  it('/friday-mode gets relevant, project-scoped knowledge in its context', async () => {
    const fake = scriptedMessages([() => sseResponse(sseEvents([{ type: 'text', text: 'Plan ready.' }]))]);
    t = await createTestApp({ fetch: fake.fetch });
    const f = await fixture(t.app);
    const c = t.app.conversations.create('c', f.project.id);
    await t.app.engine.send({ conversationId: c.id, text: '/friday-mode fix the notification handling crash on Android' }).done;
    const prompt = JSON.stringify((fake.requests[0]!.body as { messages: unknown[] }).messages.at(-1));
    expect(prompt).toContain('Relevant knowledge from FRIDAY');
    expect(prompt).toContain('Handle Android notifications in NotificationHandler');
    expect(prompt).toContain('notification crash when payload is empty');
    expect(prompt).not.toContain('Redux'); // the billing project's decision
  });
});

describe('Performance', () => {
  it('stays fast with a large graph (20k entities, 60k edges)', async () => {
    t = await createTestApp();
    const store = t.app.knowledge.store;
    const db = t.app.db;
    const words = ['inbox', 'notification', 'payment', 'login', 'profile', 'search', 'sync', 'cache', 'router', 'theme', 'upload', 'export'];
    const t0 = Date.now();
    const ids: string[] = [];
    db.transaction(() => {
      for (let i = 0; i < 20_000; i++) {
        const w = words[i % words.length]!;
        ids.push(store.upsertEntity({ type: i % 5 === 0 ? 'commit' : i % 5 === 1 ? 'task' : 'file', key: `bench:${i}`, name: `${w} ${i % 3 === 0 ? 'handler' : 'service'} ${i}`, summary: `${w} change number ${i}`, projectId: `p${i % 4}`, confidence: 1, provenance: 'derived', sources: [], observedAt: isoDaysAgo(i % 400) }).id);
      }
      for (let i = 0; i < 60_000; i++) store.upsertEdge({ type: 'COMMIT_MODIFIES_FILE', fromId: ids[(i * 7) % ids.length]!, toId: ids[(i * 13 + 1) % ids.length]!, projectId: 'p0', confidence: 1, provenance: 'derived' });
    })();
    const insertMs = Date.now() - t0;
    const timings: Record<string, number> = { insert_20k_entities_60k_edges: insertMs };
    for (const [label, q] of [
      ['keyword_project', { text: 'notification handler', projectId: 'p1' }],
      ['files_modified_intent', { text: 'which files were modified for payment sync', projectId: 'p0' }],
      ['time_range', { text: 'what work was completed last month', projectId: 'p2' }],
      ['global', { text: 'router theme cache', projectId: null }],
    ] as const) {
      const s = Date.now();
      await t.app.knowledge.query(q);
      timings[`query_${label}`] = Date.now() - s;
    }
    let s = Date.now();
    t.app.knowledge.neighbors(ids[123]!, 60);
    timings.neighbors_60 = Date.now() - s;
    s = Date.now();
    t.app.knowledge.timeline({ projectId: 'p1', granularity: 'month' });
    timings.timeline = Date.now() - s;
    writeFileSync(path.join(t.dir, 'bench.json'), JSON.stringify(timings));
    if (process.env.KG_BENCH_OUT) writeFileSync(process.env.KG_BENCH_OUT, JSON.stringify(timings, null, 2));
    for (const [k, v] of Object.entries(timings)) if (k.startsWith('query') || k === 'neighbors_60' || k === 'timeline') expect(v, k).toBeLessThan(1500);
    expect(existsSync(path.join(t.dir, 'bench.json'))).toBe(true);
  }, 120_000);
});
