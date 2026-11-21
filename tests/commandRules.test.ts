import { realpathSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, CommandRule } from '../src/shared/types';
import { assessCommand } from '../src/main/security/commandPolicy';
import { describeRule, ruleCandidate, ruleMatches } from '../src/main/security/commandRules';
import { createHandlers, type ShellDeps } from '../src/main/ipc/handlers';
import { dispatch } from '../src/main/ipc/dispatch';
import { createTestApp, waitFor, type TestApp } from './helpers/app';
import { scriptedMessages, sseEvents, sseResponse } from './helpers/fakeAnthropic';

let t: TestApp;
afterEach(async () => {
  await t?.cleanup();
});

const ROOTS = ['/Users/me/work'];
const rule = (r: Omit<CommandRule, 'id' | 'createdAt'>): CommandRule => ({ ...r, id: 'r1', createdAt: '' });

describe('syntax checks do not need approval', () => {
  it('treats php -l / ruby -c / node --check on files as safe, but not other interpreter use', () => {
    expect(assessCommand('php', ['-l', 'api/_lib.php'], ROOTS).risk).toBe('execute');
    expect(assessCommand('php', ['--syntax-check', 'a.php', 'b.php'], ROOTS).risk).toBe('execute');
    expect(assessCommand('ruby', ['-c', 'x.rb'], ROOTS).risk).toBe('execute');
    expect(assessCommand('node', ['--check', 'x.js'], ROOTS).risk).toBe('execute');
    expect(assessCommand('php', ['--version'], ROOTS).risk).toBe('execute');
    // Running code, inline code, or extra flags that could load code still ask.
    expect(assessCommand('php', ['api/_lib.php'], ROOTS).risk).toBe('high');
    expect(assessCommand('php', ['-r', 'echo 1;'], ROOTS).risk).toBe('high');
    expect(assessCommand('php', ['-l', '-d', 'auto_prepend_file=x.php', 'a.php'], ROOTS).risk).toBe('high');
    expect(assessCommand('php', ['-l'], ROOTS).risk).toBe('high');
    // A file outside the authorized folders still asks.
    expect(assessCommand('php', ['-l', '/etc/x.php'], ROOTS).risk).toBe('high');
  });
});

describe('Always allow rules', () => {
  it('generalises to the leading flags/sub-commands and stops at the first path', () => {
    const c = ruleCandidate('php', ['artisan', 'migrate:status'], '/Users/me/work/stocks')!;
    expect(c).toMatchObject({ program: 'php', args: ['artisan', 'migrate:status'], exact: false, folder: '/Users/me/work/stocks' });
    expect(describeRule(c)).toBe('php artisan migrate:status …');
    expect(ruleCandidate('python3', ['-m', 'pytest', 'tests/a.py'], '/w')).toMatchObject({ args: ['-m', 'pytest'], exact: false });
    // Nothing general to keep → exactly this command.
    expect(ruleCandidate('node', ['build.js'], '/w')).toMatchObject({ args: ['build.js'], exact: true });
    expect(describeRule(ruleCandidate('sleep', ['5'], '/w')!)).toBe('sleep 5');
  });

  it('is never offered for shells or inline code', () => {
    expect(ruleCandidate('bash', ['-c', 'ls'], '/w')).toBeNull();
    expect(ruleCandidate('zsh', ['script.sh'], '/w')).toBeNull();
    expect(ruleCandidate('node', ['-e', 'x'], '/w')).toBeNull();
    expect(ruleCandidate('python3', ['-c', 'x'], '/w')).toBeNull();
    expect(ruleCandidate('sudo', ['ls'], '/w')).toBeNull();
  });

  it('matches only the same program, prefix and folder, and never outside paths', () => {
    const r = rule({ program: 'python3', args: ['-m', 'pytest'], exact: false, folder: '/Users/me/work/stocks' });
    expect(ruleMatches(r, 'python3', ['-m', 'pytest', '-q'], '/Users/me/work/stocks', ROOTS)).toBe(true);
    expect(ruleMatches(r, '/usr/bin/python3', ['-m', 'pytest'], '/Users/me/work/stocks/api', ROOTS)).toBe(true);
    expect(ruleMatches(r, 'python3', ['-m', 'pip', 'install', 'x'], '/Users/me/work/stocks', ROOTS)).toBe(false);
    expect(ruleMatches(r, 'python3', ['-m', 'pytest'], '/Users/me/work/other', ROOTS)).toBe(false);
    expect(ruleMatches(r, 'python3', ['-m', 'pytest'], '/Users/me/work/stocks-old', ROOTS)).toBe(false);
    expect(ruleMatches(r, 'python3', ['-m', 'pytest', '/etc/passwd'], '/Users/me/work/stocks', ROOTS)).toBe(false);
    expect(ruleMatches(r, 'python3', ['-m', 'pytest', '-c', 'x'], '/Users/me/work/stocks', ROOTS)).toBe(false);
    const exact = rule({ program: 'sleep', args: ['0'], exact: true, folder: '/Users/me/work' });
    expect(ruleMatches(exact, 'sleep', ['0'], '/Users/me/work', ROOTS)).toBe(true);
    expect(ruleMatches(exact, 'sleep', ['0', '1'], '/Users/me/work', ROOTS)).toBe(false);
  });
});

describe('Always allow in a real run', () => {
  let seq = 0;
  const tool = (name: string, input: unknown) => () => sseResponse(sseEvents([{ type: 'tool_use', id: `toolu_r${++seq}`, name, input }], 'tool_use'));
  const text = (s: string) => () => sseResponse(sseEvents([{ type: 'text', text: s }]));
  const approvals = () => t.events.filter((e): e is Extract<AgentEvent, { type: 'approval_requested' }> => e.type === 'approval_requested');

  it('remembers the command for that folder; deleting files still asks; the rule can be removed', async () => {
    const fake = scriptedMessages([
      tool('run_command', { program: 'sleep', args: ['0'] }),
      text('first done'),
      tool('run_command', { program: 'sleep', args: ['0'] }),
      text('second done'),
      tool('run_command', { program: 'rm', args: ['nothing.txt'] }),
      text('third done'),
      tool('run_command', { program: 'sleep', args: ['0'] }),
      text('fourth done'),
    ]);
    t = await createTestApp({ fetch: fake.fetch });
    const run = (q: string) => {
      const c = t.app.conversations.create('c', null);
      return t.app.engine.send({ conversationId: c.id, text: q }).done;
    };

    // 1. Asks, offering "Always allow" — the user picks it.
    const first = run('wait');
    const req = await waitFor(() => approvals()[0]);
    expect(req.approval.input).toMatchObject({ alwaysAllow: 'sleep 0', alwaysAllowFolder: realpathSync(t.app.workspaceDir()) });
    t.app.approvals.resolve(req.approval.id, true, true);
    await first;
    expect(t.app.commandRules.list()).toMatchObject([{ program: 'sleep', args: ['0'], exact: true, folder: realpathSync(t.app.workspaceDir()) }]);

    // 2. Same command: runs without asking.
    await run('wait again');
    expect(approvals()).toHaveLength(1);

    // 3. A destructive command still asks and has no "Always allow".
    const third = run('delete it');
    const del = await waitFor(() => approvals()[1]);
    expect((del.approval.input as { alwaysAllow?: string }).alwaysAllow).toBeUndefined();
    t.app.approvals.resolve(del.approval.id, false, true);
    await third;
    expect(t.app.commandRules.list()).toHaveLength(1);

    // 4. Removing the rule (Settings → Permissions) makes it ask again.
    const ruleId = t.app.commandRules.list()[0]!.id;
    const h = createHandlers(t.app, {} as unknown as ShellDeps);
    expect(await dispatch(h, t.app.logger, 'permissions:rules' as never, { remove: ruleId } as never)).toEqual({ ok: true, data: [] });
    const fourth = run('wait once more');
    const again = await waitFor(() => approvals()[2]);
    expect(again.approval.summary).toMatch(/sleep 0/);
    t.app.approvals.resolve(again.approval.id, true);
    await fourth;
  });
});
