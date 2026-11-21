import path from 'node:path';
import type { CommandRule } from '@shared/types';
import type { KvRepo } from '../db/repos';
import { newId, nowIso } from '../core/util';
import { isShellOrEval, outsidePaths } from './commandPolicy';

const KEY = 'permissions:commandRules';
const MAX_RULES = 200;
/** A rule's pattern is the program plus at most this many leading words/flags. */
const MAX_PREFIX = 3;
const WORD = /^[A-Za-z][\w:-]*$/;

const within = (dir: string, root: string) => dir === root || dir.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/**
 * "Always allow" rules the user created from an approval card. A rule only ever turns an
 * elevated-risk ("high") command back into "allow"; destructive, publishing, prohibited,
 * sensitive-file and overwrite approvals can never be remembered (see registry.ts).
 *
 * Pattern: the program plus its leading flags/sub-commands, up to the first path-like argument,
 * so `php -l api/_lib.php` becomes "php -l …" and also covers `php -l api/other.php`.
 * Commands whose meaning is the code they carry (shells, `node -e`, `python -c`) are not offered.
 */
export function ruleCandidate(program: string, args: string[], cwd: string): Omit<CommandRule, 'id' | 'createdAt'> | null {
  const name = path.basename(program);
  if (!name || isShellOrEval(name, args)) return null;
  const prefix: string[] = [];
  for (const a of args) {
    if (prefix.length >= MAX_PREFIX) break;
    if (a.startsWith('-') ? /^--?[A-Za-z][\w-]*$/.test(a) : WORD.test(a)) prefix.push(a);
    else break;
  }
  // Nothing general to keep (e.g. `node build.js`): remember exactly this command.
  const exact = prefix.length === 0 && args.length > 0;
  return { program: name, args: exact ? [...args] : prefix, exact, folder: cwd };
}

export function describeRule(r: Pick<CommandRule, 'program' | 'args' | 'exact'>): string {
  return [r.program, ...r.args].join(' ') + (r.exact ? '' : ' …');
}

export function ruleMatches(r: CommandRule, program: string, args: string[], cwd: string, roots: string[]): boolean {
  if (path.basename(program) !== r.program || !within(cwd, r.folder)) return false;
  if (isShellOrEval(r.program, args)) return false;
  if (outsidePaths(args, roots).length) return false;
  if (r.exact) return args.length === r.args.length && args.every((a, i) => a === r.args[i]);
  return r.args.every((a, i) => args[i] === a);
}

export class CommandRules {
  constructor(private readonly kv: KvRepo) {}

  list(): CommandRule[] {
    return this.kv.get<CommandRule[]>(KEY) ?? [];
  }

  add(rule: Omit<CommandRule, 'id' | 'createdAt'>): CommandRule {
    const rules = this.list();
    const same = rules.find((r) => r.program === rule.program && r.folder === rule.folder && r.exact === rule.exact && r.args.join('\0') === rule.args.join('\0'));
    if (same) return same;
    const created: CommandRule = { ...rule, id: newId(), createdAt: nowIso() };
    this.kv.set(KEY, [created, ...rules].slice(0, MAX_RULES));
    return created;
  }

  remove(id: string): void {
    this.kv.set(
      KEY,
      this.list().filter((r) => r.id !== id),
    );
  }

  find(program: string, args: string[], cwd: string, roots: string[]): CommandRule | undefined {
    return this.list().find((r) => ruleMatches(r, program, args, cwd, roots));
  }
}
