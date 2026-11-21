import path from 'node:path';
import type { RiskLevel } from '@shared/types';
import type { PermissionCategory } from './permissions';

export interface CommandAssessment {
  risk: RiskLevel;
  category: PermissionCategory;
  reason: string;
}

/**
 * Conservative classification of a structured command (program + argv, no shell).
 * Not a blacklist: anything not recognised as a known development command is
 * treated as high risk and requires approval. Some programs are prohibited outright.
 */

const PROHIBITED = new Set([
  'sudo', 'su', 'doas', 'csrutil', 'spctl', 'diskutil', 'mkfs', 'newfs_apfs', 'dd', 'shutdown', 'reboot', 'halt',
  'launchctl', 'security', 'dscl', 'systemsetup', 'nvram', 'pfctl', 'tccutil', 'kextload', 'chflags', 'passwd',
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'env', 'xargs', 'eval', 'exec', 'nohup', 'osascript', 'script']);
const NETWORK = new Set(['curl', 'wget', 'ssh', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'telnet', 'ftp']);
const DESTRUCTIVE = new Set(['rm', 'rmdir', 'shred', 'unlink', 'truncate', 'kill', 'killall', 'pkill', 'chmod', 'chown', 'chgrp', 'ln', 'crontab']);
const READ_ONLY_UTILS = new Set(['ls', 'pwd', 'echo', 'which', 'whoami', 'uname', 'date', 'wc', 'head', 'tail', 'cat', 'grep', 'rg', 'find', 'sort', 'uniq', 'diff', 'file', 'stat', 'du', 'df', 'tree', 'sw_vers', 'true', 'false']);
const INTERPRETER_EVAL_FLAGS: Record<string, string[]> = {
  node: ['-e', '--eval', '-p', '--print'],
  python: ['-c'],
  python3: ['-c'],
  ruby: ['-e'],
  perl: ['-e', '-E'],
  php: ['-r'],
  deno: ['eval'],
  bun: ['-e', '--eval'],
};

const has = (args: string[], ...flags: string[]) => args.some((a) => flags.includes(a));
const sub = (args: string[]) => args.find((a) => !a.startsWith('-')) ?? '';

function assessGit(args: string[]): CommandAssessment {
  if (args.length === 1 && ['--version', 'version', '--help', '-h'].includes(args[0]!)) return { risk: 'execute', category: 'terminal', reason: 'git version/help' };
  // Skip global options like -C <dir>, -c k=v.
  const rest = [...args];
  while (rest.length && rest[0]!.startsWith('-')) {
    const flag = rest.shift()!;
    if (flag === '-C' || flag === '-c') rest.shift();
  }
  const cmd = rest[0] ?? '';
  const a = rest.slice(1);
  const read = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'blame', 'describe', 'shortlog', 'grep', 'reflog', 'cat-file', 'ls-tree', 'merge-base', 'name-rev', 'version', 'help', 'whatchanged']);
  if (read.has(cmd)) return { risk: 'execute', category: 'terminal', reason: `git ${cmd} is read-only` };
  if (cmd === 'branch') {
    if (has(a, '-d', '-D', '--delete', '-m', '-M', '--move', '-f', '--force')) return { risk: 'destructive', category: 'git.write', reason: 'deleting, renaming or force-moving a branch' };
    if (!a.filter((x) => !x.startsWith('-')).length) return { risk: 'execute', category: 'terminal', reason: 'listing branches' };
    return { risk: 'write', category: 'fs.write', reason: 'creating a branch' };
  }
  if (cmd === 'remote' && (a.length === 0 || has(a, '-v'))) return { risk: 'execute', category: 'terminal', reason: 'listing remotes' };
  if (cmd === 'tag' && a.filter((x) => !x.startsWith('-')).length === 0) return { risk: 'execute', category: 'terminal', reason: 'listing tags' };
  if (cmd === 'stash' && (a[0] === 'list' || a[0] === 'show')) return { risk: 'execute', category: 'terminal', reason: 'inspecting stashes' };
  if (cmd === 'switch' && has(a, '-c', '--create') && !has(a, '-C', '--force-create', '--discard-changes', '-f', '--force')) return { risk: 'write', category: 'fs.write', reason: 'creating and switching to a new branch' };
  if (cmd === 'push' || cmd === 'publish') return { risk: 'external', category: 'git.write', reason: 'publishing commits to a remote' };
  if (cmd === 'reset' && has(a, '--hard')) return { risk: 'destructive', category: 'git.write', reason: 'git reset --hard discards uncommitted work' };
  if (cmd === 'clean') return { risk: 'destructive', category: 'git.write', reason: 'git clean deletes untracked files' };
  if ((cmd === 'checkout' || cmd === 'restore') && (has(a, '--', '.', '-f', '--force') || cmd === 'restore')) return { risk: 'destructive', category: 'git.write', reason: 'discarding working-tree changes' };
  if (cmd === 'fetch' || cmd === 'pull' || cmd === 'clone') return { risk: 'high', category: 'network', reason: `git ${cmd} contacts a remote` };
  return { risk: 'high', category: 'git.write', reason: `git ${cmd || '(no subcommand)'} modifies repository state` };
}

function assessJsPackageManager(pm: string, args: string[]): CommandAssessment {
  const s = sub(args);
  if (['install', 'i', 'ci', 'add', 'update', 'upgrade', 'up', 'remove', 'rm', 'uninstall', 'dedupe', 'link'].includes(s) || (pm === 'yarn' && args.length === 0)) {
    return { risk: 'high', category: 'deps', reason: `${pm} ${s || 'install'} installs or changes dependencies (network + lifecycle scripts)` };
  }
  if (['publish', 'unpublish', 'deprecate', 'login', 'adduser', 'logout', 'token', 'owner', 'access', 'dist-tag'].includes(s)) {
    return { risk: 'external', category: 'git.write', reason: `${pm} ${s} affects the package registry` };
  }
  if (['test', 't', 'run', 'run-script', 'start', 'exec', 'ls', 'list', 'outdated', 'why', 'audit', 'view', 'info', 'config', 'pack', 'build', 'lint', 'typecheck', 'version', 'help'].includes(s) || has(args, '--version', '-v')) {
    if (s === 'config' && has(args, 'set', 'delete')) return { risk: 'high', category: 'terminal', reason: 'modifies package manager configuration' };
    if (s === 'version' && args.length > 1) return { risk: 'high', category: 'terminal', reason: 'bumps the package version' };
    return { risk: 'execute', category: 'terminal', reason: `${pm} ${s} runs a project script or query` };
  }
  if (pm === 'yarn' && s) return { risk: 'execute', category: 'terminal', reason: `yarn ${s} runs a project script` };
  return { risk: 'high', category: 'terminal', reason: `unrecognised ${pm} command` };
}

function assessByProgram(name: string, args: string[]): CommandAssessment {
  const s = sub(args);
  switch (name) {
    case 'git':
      return assessGit(args);
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun':
      return assessJsPackageManager(name, args);
    case 'npx':
    case 'pnpx':
      return { risk: 'high', category: 'deps', reason: `${name} may download and execute packages` };
    case 'flutter':
      if (['pub'].includes(s)) {
        const ps = args[args.indexOf('pub') + 1] ?? '';
        if (['get', 'add', 'upgrade', 'remove', 'downgrade'].includes(ps)) return { risk: 'high', category: 'deps', reason: `flutter pub ${ps} changes dependencies` };
        if (['publish'].includes(ps)) return { risk: 'external', category: 'git.write', reason: 'publishes to pub.dev' };
        return { risk: 'execute', category: 'terminal', reason: `flutter pub ${ps}` };
      }
      if (['upgrade', 'downgrade', 'channel', 'config'].includes(s)) return { risk: 'high', category: 'terminal', reason: `flutter ${s} changes the global Flutter SDK` };
      if (['analyze', 'test', 'build', 'doctor', 'devices', 'create', 'format', 'clean', 'gen-l10n', 'run', 'drive', 'emulators', 'precache', 'logs', 'assemble', 'install'].includes(s) || has(args, '--version')) {
        if (s === 'create') return { risk: 'write', category: 'fs.write', reason: 'flutter create generates project files' };
        return { risk: 'execute', category: 'terminal', reason: `flutter ${s || '--version'}` };
      }
      return { risk: 'high', category: 'terminal', reason: `unrecognised flutter command` };
    case 'dart':
      if (s === 'pub') {
        const ps = args[args.indexOf('pub') + 1] ?? '';
        if (['get', 'add', 'upgrade', 'remove', 'downgrade', 'global'].includes(ps)) return { risk: 'high', category: 'deps', reason: `dart pub ${ps} changes dependencies` };
        if (ps === 'publish') return { risk: 'external', category: 'git.write', reason: 'publishes to pub.dev' };
      }
      if (['analyze', 'test', 'format', 'fix', 'compile', 'run', 'create', 'doc', 'info'].includes(s) || has(args, '--version')) {
        return { risk: s === 'create' || s === 'fix' || s === 'format' ? 'write' : 'execute', category: s === 'create' || s === 'fix' || s === 'format' ? 'fs.write' : 'terminal', reason: `dart ${s || '--version'}` };
      }
      return { risk: 'high', category: 'terminal', reason: 'unrecognised dart command' };
    case 'gradle':
    case 'gradlew':
      if (has(args, 'publish', 'publishToMavenLocal', 'uploadArchives') || args.some((a) => /^publish/i.test(a))) return { risk: 'external', category: 'git.write', reason: 'Gradle publish task' };
      return { risk: 'execute', category: 'terminal', reason: 'Gradle build task (may download declared dependencies)' };
    case 'xcodebuild':
      if (has(args, '-exportArchive') || has(args, 'archive')) return { risk: 'high', category: 'terminal', reason: 'archives/exports a signed build' };
      return { risk: 'execute', category: 'terminal', reason: 'Xcode build/test/list' };
    case 'xcrun':
      if (s === 'simctl' && ['list', 'boot', 'install', 'launch', 'spawn'].includes(args[1] ?? '')) return { risk: 'execute', category: 'terminal', reason: 'simulator control' };
      if (['altool', 'notarytool', 'stapler'].includes(s)) return { risk: 'external', category: 'git.write', reason: 'uploads or notarizes builds' };
      if (['swift', 'swiftc', 'clang', 'xcodebuild', 'xctrace', 'llvm-cov', 'simctl'].includes(s)) return { risk: 'execute', category: 'terminal', reason: `xcrun ${s}` };
      return { risk: 'high', category: 'terminal', reason: 'unrecognised xcrun tool' };
    case 'pod':
      if (['install', 'update', 'repo', 'deintegrate', 'setup'].includes(s)) return { risk: 'high', category: 'deps', reason: `pod ${s} changes dependencies` };
      if (s === 'trunk') return { risk: 'external', category: 'git.write', reason: 'pod trunk publishes specs' };
      return { risk: 'execute', category: 'terminal', reason: `pod ${s || '--version'}` };
    case 'swift':
      if (s === 'package' && ['update', 'resolve'].includes(args[1] ?? '')) return { risk: 'high', category: 'deps', reason: 'resolves Swift package dependencies' };
      if (['build', 'test', 'run', 'package'].includes(s) || has(args, '--version')) return { risk: 'execute', category: 'terminal', reason: `swift ${s}` };
      return { risk: 'high', category: 'terminal', reason: 'unrecognised swift command' };
    case 'tsc':
    case 'vitest':
    case 'jest':
    case 'eslint':
    case 'mocha':
    case 'pytest':
    case 'ktlint':
    case 'detekt':
    case 'swiftlint':
    case 'swiftformat':
    case 'go':
    case 'cargo':
    case 'make':
    case 'cmake':
    case 'java':
    case 'javac':
    case 'kotlinc':
    case 'adb':
      if (name === 'adb' && ['install', 'uninstall', 'shell', 'push', 'root', 'reboot', 'emu'].includes(s)) return { risk: 'high', category: 'terminal', reason: `adb ${s} changes a connected device` };
      if ((name === 'go' && s === 'get') || (name === 'cargo' && ['install', 'add', 'publish'].includes(s))) return { risk: 'high', category: 'deps', reason: `${name} ${s} changes dependencies` };
      return { risk: 'execute', category: 'terminal', reason: `${name} development command` };
    case 'prettier':
      return has(args, '--write', '-w') ? { risk: 'write', category: 'fs.write', reason: 'prettier rewrites files' } : { risk: 'execute', category: 'terminal', reason: 'prettier check' };
    case 'mkdir':
    case 'touch':
    case 'cp':
      return { risk: 'write', category: 'fs.write', reason: `${name} creates files` };
    case 'mv':
      return { risk: 'high', category: 'fs.write', reason: 'mv may overwrite files' };
    case 'brew':
    case 'pip':
    case 'pip3':
    case 'gem':
    case 'bundle':
    case 'sdkmanager':
      if (['list', 'info', 'search', '--version', 'doctor', 'outdated', 'show', 'freeze', 'exec'].includes(s)) return { risk: 'execute', category: 'terminal', reason: `${name} query` };
      return { risk: 'high', category: 'deps', reason: `${name} installs software` };
    default:
      if (READ_ONLY_UTILS.has(name)) {
        if (name === 'find' && has(args, '-delete', '-exec', '-execdir', '-ok')) return { risk: 'destructive', category: 'terminal', reason: 'find with -delete/-exec' };
        return { risk: 'execute', category: 'terminal', reason: `${name} is a read-only utility` };
      }
      return { risk: 'high', category: 'terminal', reason: `"${name}" is not a recognised development command` };
  }
}

/** Absolute (or ~) path arguments that fall outside the authorized roots. */
export function outsidePaths(args: string[], roots: string[]): string[] {
  return args.filter((a) => {
    const candidate = a.includes('=') && !a.startsWith('/') ? a.slice(a.indexOf('=') + 1) : a;
    if (!candidate.startsWith('/') && !candidate.startsWith('~')) return false;
    const abs = candidate.startsWith('~') ? candidate.replace(/^~/, process.env.HOME ?? '~') : candidate;
    return !roots.some((r) => abs === r || abs.startsWith(r.endsWith('/') ? r : r + '/'));
  });
}

/** Shells and interpreters evaluating inline code: what they do is the argument itself. */
export function isShellOrEval(name: string, args: string[]): boolean {
  if (SHELLS.has(name) || PROHIBITED.has(name)) return true;
  const evalFlags = INTERPRETER_EVAL_FLAGS[name];
  return !!evalFlags && has(args, ...evalFlags);
}

/**
 * `php -l file.php`, `ruby -c file.rb`, `node --check file.js` only parse the file, and
 * `--version` only prints it. Every other argument must be a plain file name (no extra flags,
 * which could load or run other code).
 */
function isSyntaxCheck(name: string, args: string[]): boolean {
  if (args.length === 1 && ['--version', '-v', '-V'].includes(args[0]!)) return true;
  const check: Record<string, string[]> = { php: ['-l', '--syntax-check'], ruby: ['-c'], node: ['--check', '-c'] };
  const flags = check[name];
  if (!flags || !flags.includes(args[0] ?? '')) return false;
  const files = args.slice(1);
  return files.length > 0 && files.every((f) => !f.startsWith('-'));
}

export function assessCommand(program: string, args: string[], roots: string[]): CommandAssessment {
  const name = path.basename(program);
  if (!program || /[;&|`$<>(){}*?\n]/.test(program)) {
    return { risk: 'prohibited', category: 'terminal', reason: 'The program name contains shell metacharacters. Pass the program and its arguments separately.' };
  }
  if (PROHIBITED.has(name)) return { risk: 'prohibited', category: 'terminal', reason: `"${name}" is never run by FRIDAY (privilege escalation or system configuration).` };
  if (args.some((a) => a.includes('\0'))) return { risk: 'prohibited', category: 'terminal', reason: 'Arguments contain NUL bytes.' };

  let result: CommandAssessment;
  if (SHELLS.has(name)) result = { risk: 'high', category: 'terminal', reason: `${name} runs arbitrary shell code` };
  else if (NETWORK.has(name)) result = { risk: 'external', category: 'network', reason: `${name} transfers data over the network` };
  else if (DESTRUCTIVE.has(name)) result = { risk: 'destructive', category: 'terminal', reason: `${name} can delete data or change permissions` };
  else if (INTERPRETER_EVAL_FLAGS[name] && has(args, ...INTERPRETER_EVAL_FLAGS[name]!)) result = { risk: 'high', category: 'terminal', reason: `${name} evaluating inline code` };
  else if (INTERPRETER_EVAL_FLAGS[name] && isSyntaxCheck(name, args)) result = { risk: 'execute', category: 'terminal', reason: `${name} syntax check or version (does not run the code)` };
  else if (INTERPRETER_EVAL_FLAGS[name]) result = { risk: 'high', category: 'terminal', reason: `${name} runs a script` };
  else result = assessByProgram(name === 'gradlew' || name === 'gradlew.bat' ? 'gradlew' : name, args);

  // Arguments that reference absolute paths outside the authorized roots raise the risk.
  const outside = outsidePaths(args, roots);
  if (outside.length && (result.risk === 'execute' || result.risk === 'write' || result.risk === 'read')) {
    result = { risk: 'high', category: result.category, reason: `${result.reason}; references paths outside authorized directories (${outside.slice(0, 2).join(', ')})` };
  }
  return result;
}
