import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findTranscript, hostFromEntrypoint, readSessionRegistry, TranscriptTaskTracker } from '../src/main/jarvis/claudeTasks';
import { ClaudeMonitor } from '../src/main/jarvis/claudeMonitor';
import { tempDir } from './helpers/env';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
const dir = () => {
  const t = tempDir('friday-cct-');
  cleanups.push(t.cleanup);
  return t.dir;
};
const j = (o: object) => JSON.stringify(o);
const T = (s: number) => new Date(Date.parse('2026-11-21T10:00:00Z') + s * 1000).toISOString();
const launch = (id: string, name: string, input: object, s: number, extra: object = {}) => j({ type: 'assistant', isSidechain: false, timestamp: T(s), message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id, name, input }] }, ...extra });
const result = (id: string, content: string, toolUseResult: object, s: number, isError = false) => j({ type: 'user', isSidechain: false, timestamp: T(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, toolUseResult });
const notify = (taskId: string, toolUseId: string | null, status: string, summary: string, s: number) =>
  j({ type: 'queue-operation', operation: 'enqueue', timestamp: T(s), content: `<task-notification>\n<task-id>${taskId}</task-id>\n${toolUseId ? `<tool-use-id>${toolUseId}</tool-use-id>\n` : ''}<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>` });

describe('background task tracking from a transcript', () => {
  it('follows shells and subagents from launch to completion, incrementally', async () => {
    const d = dir();
    const file = path.join(d, 's.jsonl');
    const out = path.join('/private/tmp', `friday-test-${process.pid}`, 'tasks', 'b1.output');
    await fs.mkdir(path.dirname(out), { recursive: true });
    cleanups.push(() => void fs.rm(path.dirname(path.dirname(out)), { recursive: true, force: true }));
    await fs.writeFile(out, 'building…\n');
    await fs.writeFile(
      file,
      [
        launch('tu1', 'Bash', { command: 'npm test', description: 'Run tests in the background', run_in_background: true }, 0),
        result('tu1', `Command running in background with ID: b1. Output is being written to: ${out}. You will be notified when it completes.`, { backgroundTaskId: 'b1' }, 1),
        launch('tu2', 'Agent', { description: 'Research Compose APIs', subagent_type: 'web-fetch', prompt: 'x' }, 2),
        launch('tu3', 'Bash', { command: 'python3 -m http.server 8765', description: 'Serve the site', run_in_background: true }, 3),
        result('tu3', 'Command running in background with ID: b3.', { backgroundTaskId: 'b3' }, 4),
        launch('tu4', 'Bash', { command: 'ls', description: 'not background' }, 5),
        launch('tu9', 'Bash', { command: 'echo sub', description: 'Sidechain task', run_in_background: true }, 5, { isSidechain: true }),
        j({ type: 'user', message: { role: 'user', content: 'a huge unrelated line '.repeat(1000) } }),
        '{not json',
      ].join('\n') + '\n',
    );
    const tr = new TranscriptTaskTracker(file);
    await tr.update();
    let list = await tr.list({ alive: true, now: Date.parse(T(10)) });
    expect(list.map((t) => [t.kind, t.title, t.status])).toEqual([
      ['shell', 'Serve the site', 'running'],
      ['agent', 'Research Compose APIs', 'running'],
      ['shell', 'Run tests in the background', 'running'],
    ]);
    const tests = list.find((t) => t.taskId === 'b1')!;
    expect(tests.outputBytes).toBe(Buffer.byteLength('building…\n'));
    expect(tests.lastOutputAt).not.toBeNull();
    expect(list.find((t) => t.kind === 'agent')!.detail).toBe('web-fetch');

    // Later: the test run finishes, the agent reports back, the server is stopped, plus a partial line.
    await fs.appendFile(
      file,
      [
        notify('b1', 'tu1', 'completed', 'Background command &quot;Run tests in the background&quot; completed (exit code 0)', 20),
        j({ type: 'queue-operation', operation: 'remove', timestamp: T(21), content: '<task-notification><task-id>b3</task-id><status>completed</status></task-notification>' }),
        result('tu2', 'report delivered', { status: 'completed' }, 25),
        launch('tu5', 'TaskStop', { task_id: 'b3' }, 30),
        result('tu5', 'stopped', {}, 31),
      ].join('\n') + '\n' + '{"type":"assistant","partial',
    );
    await tr.update();
    list = await tr.list({ alive: true, now: Date.parse(T(40)) });
    expect(list.map((t) => [t.title, t.status])).toEqual([
      ['Serve the site', 'killed'],
      ['Research Compose APIs', 'completed'],
      ['Run tests in the background', 'completed'],
    ]);
    expect(list.find((t) => t.taskId === 'b1')!.summary).toBe('Background command "Run tests in the background" completed (exit code 0)');
    // Finished tasks drop off after the recent window.
    expect(await tr.list({ alive: true, now: Date.parse(T(40)) + 16 * 60_000 })).toEqual([]);
  });

  it('marks failures, session-end notices and tasks orphaned by a dead session', async () => {
    const d = dir();
    const file = path.join(d, 's.jsonl');
    await fs.writeFile(
      file,
      [
        launch('a', 'Bash', { command: 'make', description: 'Build', run_in_background: true }, 0),
        result('a', 'Command running in background with ID: x1.', { backgroundTaskId: 'x1' }, 1),
        launch('b', 'Bash', { command: 'serve', description: 'Server A', run_in_background: true }, 2),
        result('b', 'Command running in background with ID: x2.', { backgroundTaskId: 'x2' }, 3),
        launch('c', 'Bash', { command: 'serve2', description: 'Server B', run_in_background: true }, 4),
        result('c', 'Command running in background with ID: x3.', { backgroundTaskId: 'x3' }, 5),
        launch('d', 'Bash', { command: `curl -H "x-api-key: ${['sk', 'ant', 'api03', 'Q1w2E3r4T5y6U7i8O9p0AaSsDdFf'].join('-')}" x`, run_in_background: true }, 6),
        launch('e', 'Agent', { description: 'Bad agent' }, 7),
        result('e', 'agent crashed', {}, 8, true),
        notify('x1', 'a', 'failed', 'Background command "Build" failed (exit code 2)', 10),
        notify('x2', null, 'stopped', '2 background shell command tasks didn’t finish before the previous session ended. Task ids: x2, x3.', 11),
      ].join('\n') + '\n',
    );
    const tr = new TranscriptTaskTracker(file);
    await tr.update();
    const list = await tr.list({ alive: false, now: Date.parse(T(20)) });
    const by = Object.fromEntries(list.map((t) => [t.title.slice(0, 9), t.status]));
    expect(by).toMatchObject({ Build: 'failed', 'Server A': 'stopped', 'Server B': 'stopped', 'Bad agent': 'failed' });
    const curl = list.find((t) => t.title.startsWith('curl'))!;
    expect(curl.status).toBe('stopped'); // still "running" in the transcript but its session is gone
    expect(curl.title).not.toMatch(/sk-ant-api03-Q1w2/);
  });
});

describe('session registry', () => {
  it('reads <pid>.json entries only (never .key files) and finds transcripts', async () => {
    const d = dir();
    await fs.mkdir(path.join(d, 'sessions'));
    await fs.writeFile(path.join(d, 'sessions', '3006.json'), j({ pid: 3006, sessionId: 'sid-1', cwd: '/Users/me/my_proj', status: 'busy', entrypoint: 'claude-vscode', name: 'my-proj-1f', kind: 'interactive', startedAt: 1 }));
    await fs.writeFile(path.join(d, 'sessions', '3006.abc.key'), 'SECRET');
    await fs.writeFile(path.join(d, 'sessions', 'junk.json'), '{');
    const reg = await readSessionRegistry(d);
    expect([...reg.keys()]).toEqual([3006]);
    expect(reg.get(3006)).toMatchObject({ sessionId: 'sid-1', status: 'busy', name: 'my-proj-1f' });
    expect(hostFromEntrypoint('claude-vscode')).toBe('VS Code');
    expect(hostFromEntrypoint('cli')).toBe('Terminal');

    const pdir = path.join(d, 'projects', '-Users-me-my-proj');
    await fs.mkdir(pdir, { recursive: true });
    await fs.writeFile(path.join(pdir, 'sid-1.jsonl'), '');
    expect(await findTranscript('sid-1', '/Users/me/my_proj', d)).toBe(path.join(pdir, 'sid-1.jsonl'));
    expect(await findTranscript('sid-1', '/elsewhere', d)).toBe(path.join(pdir, 'sid-1.jsonl'));
    expect(await findTranscript('nope', null, d)).toBeNull();
  });

  it('merges registry status, child processes and background tasks into sessions', async () => {
    const d = dir();
    await fs.mkdir(path.join(d, 'sessions'));
    await fs.writeFile(path.join(d, 'sessions', '300.json'), j({ pid: 300, sessionId: 'sid-9', cwd: '/Users/me/app', status: 'idle', entrypoint: 'claude-vscode', name: 'app-2' }));
    const pdir = path.join(d, 'projects', '-Users-me-app');
    await fs.mkdir(pdir, { recursive: true });
    await fs.writeFile(path.join(pdir, 'sid-9.jsonl'), launch('z', 'Bash', { command: 'gradle build', description: 'Gradle build', run_in_background: true }, 0) + '\n');
    const ps = ['  300     1  40.0    10:00 /Users/me/.local/bin/claude', '  301   300   0.0    01:00 /bin/zsh -c gradle build', '  302   301  90.0    01:00 java -jar gradle.jar', '  400     1   0.0    00:30 claude'].join('\n');
    const m = new ClaudeMonitor({ emit: () => {}, binary: async () => null, load: () => null, save: () => {}, selfPid: 1, ps: async () => ps, lsof: async () => '', claudeDir: d });
    // pid 1 is "FRIDAY" here, so give the sessions another parent.
    const m2 = new ClaudeMonitor({ emit: () => {}, binary: async () => null, load: () => null, save: () => {}, selfPid: 99, ps: async () => ps.replace(/ {5}1 {2}/g, '     7  '), lsof: async () => '', claudeDir: d });
    expect(await m.sessions()).toEqual([]);
    const s = await m2.sessions();
    const app = s.find((x) => x.pid === 300)!;
    expect(app).toMatchObject({ sessionId: 'sid-9', name: 'app-2', host: 'VS Code', project: 'app', state: 'idle', stateSource: 'claude', childProcesses: 2 });
    expect(app.tasks.map((t) => [t.title, t.status])).toEqual([['Gradle build', 'running']]);
    expect(s.find((x) => x.pid === 400)).toMatchObject({ stateSource: 'cpu', tasks: [], childProcesses: 0 });
  });
});
