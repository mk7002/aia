import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { FridayError } from '../core/errors';
import { assessCommand } from '../security/commandPolicy';
import { detectProject } from '../projects/detect';
import { walkFiles } from '../projects/fileWalker';
import { which } from '../projects/toolchains';
import { formatRunResult, runProcess, type RunResult } from './processRunner';
import { defineTool, type ToolContext } from './types';

// ---------------------------------------------------------------- command execution

async function resolveProgram(program: string, cwd: string, ctx: ToolContext): Promise<string> {
  if (program.includes('/')) {
    const c = await ctx.services.pathGuard.check(program, cwd);
    if (!c.exists) throw new FridayError('not_found', `${program} does not exist in ${cwd}`);
    return c.resolved;
  }
  const bin = await which(program);
  if (!bin) {
    throw new FridayError('not_found', `"${program}" is not installed or not on PATH.`, {
      suggestedAction: 'Run detect_toolchains to see what is available, and tell the user which toolchain is missing.',
    });
  }
  return bin;
}

async function resolveCwd(ctx: ToolContext, cwd?: string): Promise<string> {
  const c = await ctx.services.pathGuard.check(cwd ?? ctx.cwd, ctx.cwd);
  if (!c.exists) throw new FridayError('not_found', `Working directory does not exist: ${cwd}`);
  const st = await fs.stat(c.resolved);
  if (!st.isDirectory()) throw new FridayError('validation', 'cwd must be a directory');
  return c.resolved;
}

export async function execCommand(ctx: ToolContext, program: string, args: string[], cwd: string, timeoutMs?: number): Promise<RunResult> {
  const bin = await resolveProgram(program, cwd, ctx);
  const s = ctx.services.settings();
  return runProcess(bin, args, { cwd, timeoutMs: Math.min(timeoutMs ?? s.agent.commandTimeoutMs, s.agent.commandTimeoutMs), signal: ctx.signal });
}

function commandOutput(r: RunResult) {
  return {
    content: formatRunResult(r),
    exitCode: r.exitCode,
    isError: r.exitCode !== 0,
    untrusted: true,
    untrustedSource: `command output (${path.basename(r.program)})`,
    data: { exitCode: r.exitCode, timedOut: r.timedOut, cancelled: r.cancelled, durationMs: r.durationMs, stdout: r.stdout.slice(-20_000), stderr: r.stderr.slice(-4000) },
  };
}

const runOutput = z.object({ exitCode: z.number().nullable(), timedOut: z.boolean(), cancelled: z.boolean(), durationMs: z.number(), stdout: z.string().optional(), stderr: z.string().optional() });

export const runCommand = defineTool({
  name: 'run_command',
  description:
    'Run a program with explicit arguments (no shell: pipes, redirects, globbing and && are not supported). Captures stdout/stderr and the exit code. ' +
    'Known non-destructive development commands (tests, builds, analyzers, git queries) run automatically; installs, network access, destructive or unknown commands need user approval. Use non-interactive flags.',
  input: z.object({
    program: z.string().min(1).max(200).describe('Executable name on PATH (e.g. "flutter") or a relative path such as "./gradlew"'),
    args: z.array(z.string().max(4000)).max(200).default([]),
    cwd: z.string().max(4096).optional().describe('Working directory (default: current project or workspace)'),
    timeoutSeconds: z.number().int().min(1).max(14_400).optional(),
    purpose: z.string().max(300).optional().describe('Why this command is being run'),
  }),
  output: runOutput,
  category: 'terminal',
  risk: 'execute',
  timeoutMs: 4 * 3_600_000,
  summarize: (i) => `$ ${[i.program, ...i.args].join(' ')}${i.cwd ? `  (in ${i.cwd})` : ''}`,
  async assess(i, ctx) {
    const cwd = await resolveCwd(ctx, i.cwd);
    const a = assessCommand(i.program, i.args, ctx.services.pathGuard.getRoots());
    return { risk: a.risk, category: a.category, reason: a.reason, summary: `$ ${[i.program, ...i.args].join(' ')}  (in ${cwd})`, command: { program: i.program, args: i.args, cwd } };
  },
  async execute(i, ctx) {
    const cwd = await resolveCwd(ctx, i.cwd);
    ctx.progress?.(`Running ${i.program} ${i.args.join(' ')}`.slice(0, 200));
    const r = await execCommand(ctx, i.program, i.args, cwd, i.timeoutSeconds ? i.timeoutSeconds * 1000 : undefined);
    ctx.services.logger.info('tool', 'command.executed', `${[i.program, ...i.args].join(' ')} → ${r.timedOut ? 'timeout' : r.cancelled ? 'cancelled' : `exit ${r.exitCode}`}`, { cwd, durationMs: r.durationMs }, ctx.taskId);
    return commandOutput(r);
  },
});

// ---------------------------------------------------------------- git

const repoArg = z.string().max(4096).optional().describe('Repository directory (default: current project)');

async function git(ctx: ToolContext, repo: string | undefined, args: string[]): Promise<RunResult & { cwd: string }> {
  const cwd = await resolveCwd(ctx, repo);
  const r = await execCommand(ctx, 'git', args, cwd, 120_000);
  return { ...r, cwd };
}

function gitResult(r: RunResult) {
  if (r.exitCode !== 0) {
    const msg = r.stderr.trim() || r.stdout.trim() || `git exited with ${r.exitCode}`;
    return { content: `git ${r.args.join(' ')} failed: ${msg}`, isError: true, exitCode: r.exitCode, untrusted: true, untrustedSource: 'git output' };
  }
  return { content: r.stdout.trim() || '(no output)', exitCode: 0, untrusted: true, untrustedSource: 'git output' };
}

const gitOut = z.object({}).passthrough();

export const gitStatus = defineTool({
  name: 'git_status',
  description: 'Show branch, ahead/behind, and changed files (staged, unstaged, untracked). Use before modifying a repository.',
  input: z.object({ repo: repoArg }),
  output: z.object({ branch: z.string().nullable(), clean: z.boolean(), changed: z.number() }),
  category: 'fs.read',
  risk: 'read',
  summarize: (i) => `git status${i.repo ? ` (${i.repo})` : ''}`,
  async assess(i, ctx) {
    await resolveCwd(ctx, i.repo);
    return { risk: 'read' };
  },
  async execute(i, ctx) {
    const r = await git(ctx, i.repo, ['status', '--porcelain=v1', '--branch']);
    if (r.exitCode !== 0) return gitResult(r);
    const lines = r.stdout.split('\n').filter(Boolean);
    const head = lines[0]?.startsWith('##') ? lines.shift()!.slice(3) : null;
    const branch = head ? head.split('...')[0]!.replace(/^No commits yet on /, '') : null;
    const describe = (code: string) => {
      const map: Record<string, string> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', U: 'conflict', '?': 'untracked' };
      return map[code.trim()[0] ?? ''] ?? code;
    };
    const files = lines.map((l) => {
      const x = l[0]!;
      const y = l[1]!;
      const p = l.slice(3);
      const where = x === '?' ? 'untracked' : x !== ' ' && y !== ' ' ? 'staged+unstaged' : x !== ' ' ? 'staged' : 'unstaged';
      return `${where.padEnd(15)} ${describe(x !== ' ' ? x : y).padEnd(9)} ${p}`;
    });
    return {
      content: `Branch: ${head ?? 'unknown'}\n${files.length ? `${files.length} changed file(s):\n${files.join('\n')}` : 'Working tree clean.'}`,
      data: { branch, clean: files.length === 0, changed: files.length },
      untrusted: true,
      untrustedSource: 'git output',
    };
  },
});

export const gitDiff = defineTool({
  name: 'git_diff',
  description: 'Show the diff of uncommitted changes (or staged changes, or against a ref). Optionally limit to a path.',
  input: z.object({ repo: repoArg, staged: z.boolean().default(false), ref: z.string().regex(/^[\w./~^@{}-]+$/).max(200).optional(), path: z.string().max(4096).optional(), statOnly: z.boolean().default(false) }),
  output: gitOut,
  category: 'fs.read',
  risk: 'read',
  summarize: (i) => `git diff${i.staged ? ' --staged' : ''}${i.ref ? ` ${i.ref}` : ''}${i.path ? ` -- ${i.path}` : ''}`,
  async assess(i, ctx) {
    await resolveCwd(ctx, i.repo);
    return { risk: 'read' };
  },
  async execute(i, ctx) {
    const args = ['diff', '--no-color'];
    if (i.statOnly) args.push('--stat');
    if (i.staged) args.push('--staged');
    if (i.ref) args.push(i.ref);
    if (i.path) args.push('--', i.path);
    return gitResult(await git(ctx, i.repo, args));
  },
});

export const gitLog = defineTool({
  name: 'git_log',
  description: 'Show recent commits (hash, author, date, subject), optionally for a path or with changed-file stats. Useful to find regressions and summarize work.',
  input: z.object({ repo: repoArg, limit: z.number().int().min(1).max(200).default(20), path: z.string().max(4096).optional(), withStats: z.boolean().default(false), since: z.string().max(50).optional() }),
  output: gitOut,
  category: 'fs.read',
  risk: 'read',
  summarize: (i) => `git log -${i.limit}${i.path ? ` -- ${i.path}` : ''}`,
  async assess(i, ctx) {
    await resolveCwd(ctx, i.repo);
    return { risk: 'read' };
  },
  async execute(i, ctx) {
    const args = ['log', `-${i.limit}`, '--no-color', '--date=iso-strict', '--pretty=format:%h %ad %an%n    %s'];
    if (i.withStats) args.push('--stat');
    if (i.since) args.push(`--since=${i.since}`);
    if (i.path) args.push('--', i.path);
    return gitResult(await git(ctx, i.repo, args));
  },
});

export const gitBranches = defineTool({
  name: 'git_branches',
  description: 'List local and remote branches with their last commit.',
  input: z.object({ repo: repoArg }),
  output: gitOut,
  category: 'fs.read',
  risk: 'read',
  summarize: () => 'git branch -a',
  async assess(i, ctx) {
    await resolveCwd(ctx, i.repo);
    return { risk: 'read' };
  },
  async execute(i, ctx) {
    return gitResult(await git(ctx, i.repo, ['branch', '-a', '-vv', '--no-color']));
  },
});

export const gitCreateBranch = defineTool({
  name: 'git_create_branch',
  description: 'Create a new branch from the current HEAD and switch to it. Uncommitted changes are carried over, never discarded.',
  input: z.object({ repo: repoArg, name: z.string().regex(/^(?!-)[\w./-]+$/).max(200) }),
  output: gitOut,
  category: 'fs.write',
  risk: 'write',
  summarize: (i) => `git switch -c ${i.name}`,
  async assess(i, ctx) {
    await resolveCwd(ctx, i.repo);
    return { risk: 'write' };
  },
  async execute(i, ctx) {
    return gitResult(await git(ctx, i.repo, ['switch', '-c', i.name]));
  },
});

export const gitCommit = defineTool({
  name: 'git_commit',
  description: 'Stage the given paths (or all tracked changes) and create a commit. Always requires user approval.',
  input: z.object({ repo: repoArg, message: z.string().min(3).max(5000), paths: z.array(z.string().max(4096)).max(500).optional(), all: z.boolean().default(false) }),
  output: gitOut,
  category: 'git.write',
  risk: 'high',
  summarize: (i) => `git commit -m "${i.message.split('\n')[0]}"${i.paths ? ` (${i.paths.length} paths)` : i.all ? ' (all tracked changes)' : ''}`,
  async assess(i, ctx) {
    const cwd = await resolveCwd(ctx, i.repo);
    if (!i.paths?.length && !i.all) throw new FridayError('validation', 'Specify paths to commit or set all=true');
    const stat = await execCommand(ctx, 'git', ['diff', '--stat', '--no-color', ...(i.all ? ['HEAD'] : ['--', ...(i.paths ?? [])])], cwd, 60_000);
    return { risk: 'high', reason: 'commits change repository history', preview: stat.stdout };
  },
  async execute(i, ctx) {
    if (i.paths?.length) {
      const add = await git(ctx, i.repo, ['add', '--', ...i.paths]);
      if (add.exitCode !== 0) return gitResult(add);
    }
    const r = await git(ctx, i.repo, ['commit', ...(i.all ? ['-a'] : []), '-m', i.message]);
    ctx.services.logger.info('tool', 'git.commit', `Committed: ${i.message.split('\n')[0]}`, { exitCode: r.exitCode }, ctx.taskId);
    return gitResult(r);
  },
});

export const gitPush = defineTool({
  name: 'git_push',
  description: 'Push the current branch to its remote. Publishes code externally — always requires explicit user approval.',
  input: z.object({ repo: repoArg, remote: z.string().regex(/^[\w.-]+$/).default('origin'), branch: z.string().regex(/^(?!-)[\w./-]+$/).optional(), setUpstream: z.boolean().default(false) }),
  output: gitOut,
  category: 'git.write',
  risk: 'external',
  summarize: (i) => `git push ${i.remote}${i.branch ? ` ${i.branch}` : ''}`,
  async assess(i, ctx) {
    await resolveCwd(ctx, i.repo);
    return { risk: 'external', reason: 'publishes commits to a remote repository' };
  },
  async execute(i, ctx) {
    const args = ['push', ...(i.setUpstream ? ['-u'] : []), i.remote, ...(i.branch ? [i.branch] : [])];
    const r = await git(ctx, i.repo, args);
    ctx.services.logger.warn('tool', 'git.push', `Pushed to ${i.remote}`, { exitCode: r.exitCode }, ctx.taskId);
    if (r.exitCode === 0) return { content: (r.stdout + r.stderr).trim() || 'Pushed.', exitCode: 0, untrusted: true, untrustedSource: 'git output' };
    return gitResult(r);
  },
});

// ---------------------------------------------------------------- projects & toolchains

export const createProject = defineTool({
  name: 'create_project',
  description:
    'Create a new, empty project directory in the FRIDAY workspace and register it as a project. Refuses if the directory already exists and is not empty. ' +
    'After creating it, scaffold with run_command (e.g. `flutter create .` with cwd set to the project) or write_file, then validate with the project’s analyzers/tests.',
  input: z.object({
    name: z.string().min(1).max(100),
    directory: z.string().regex(/^[\w.-]+$/).max(100).optional().describe('Directory name inside the workspace (default: slug of name). Flutter requires lowercase_with_underscores.'),
    description: z.string().max(1000).default(''),
    technologies: z.array(z.string().max(50)).max(20).default([]),
  }),
  output: z.object({ projectId: z.string(), path: z.string(), created: z.boolean() }),
  category: 'fs.write',
  risk: 'write',
  summarize: (i) => `Create project "${i.name}" in workspace${i.directory ? `/${i.directory}` : ''}`,
  async execute(i, ctx) {
    const { project, created } = await ctx.services.projects.createInWorkspace(i);
    if (ctx.taskId) ctx.services.tasks.update(ctx.taskId, { projectId: project.id });
    ctx.services.tasks.recordFileChange(ctx.taskId, project.path, 'created', 'project directory');
    return {
      content: `${created ? 'Created' : 'Using existing empty'} project directory ${project.path} (project id ${project.id}). Use this path as cwd for scaffolding commands and file writes.`,
      data: { projectId: project.id, path: project.path, created },
    };
  },
});

export const inspectProject = defineTool({
  name: 'inspect_project',
  description: 'Inspect a project directory: detected technologies, manifests, entry points, conventional build/test commands, top-level layout and file counts. Use first when analysing an unfamiliar codebase.',
  input: z.object({ path: z.string().max(4096).optional() }),
  output: z.object({ technologies: z.array(z.string()), files: z.number() }),
  category: 'fs.read',
  risk: 'read',
  timeoutMs: 120_000,
  summarize: (i) => `Inspect project ${i.path ?? '.'}`,
  async assess(i, ctx) {
    await resolveCwd(ctx, i.path);
    return { risk: 'read' };
  },
  async execute(i, ctx) {
    const dir = await resolveCwd(ctx, i.path);
    const det = await detectProject(dir);
    const s = ctx.services.settings();
    const { entries, truncated } = await walkFiles(dir, { excludedNames: s.workspace.excludedNames, maxFiles: 20_000, signal: ctx.signal });
    const files = entries.filter((e) => !e.isDirectory);
    const byExt = new Map<string, number>();
    for (const f of files) {
      const ext = path.extname(f.relPath) || '(none)';
      byExt.set(ext, (byExt.get(ext) ?? 0) + 1);
    }
    const top = entries.filter((e) => !e.relPath.includes('/')).map((e) => `${e.relPath}${e.isDirectory ? '/' : ''}`);
    const exts = [...byExt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([e, n]) => `${e}: ${n}`);
    const largest = [...files].sort((a, b) => b.size - a.size).slice(0, 5).map((f) => `${f.relPath} (${Math.round(f.size / 1024)} KB)`);
    const content = [
      `Project: ${dir}`,
      `Technologies: ${det.technologies.join(', ') || 'unknown'}`,
      `Manifests: ${det.manifests.join(', ') || 'none found'}`,
      `Entry points: ${det.entryPoints.join(', ') || 'none detected'}`,
      `Build commands (conventional, unverified): ${det.buildCommands.join(' | ') || 'none'}`,
      `Test commands (conventional, unverified): ${det.testCommands.join(' | ') || 'none'}`,
      `Files: ${files.length}${truncated ? '+ (limit reached)' : ''} — ${exts.join(', ')}`,
      `Largest files: ${largest.join(', ')}`,
      `Top level:\n  ${top.join('\n  ')}`,
    ].join('\n');
    return { content, data: { technologies: det.technologies, files: files.length }, untrusted: true, untrustedSource: 'project inspection' };
  },
});

export const detectToolchains = defineTool({
  name: 'detect_toolchains',
  description: 'Detect installed development toolchains and versions (Node, npm, pnpm, Flutter, Dart, Java, Gradle, adb, Xcode, Swift, CocoaPods, Python, Git). Run before builds to avoid assuming a tool exists.',
  input: z.object({ refresh: z.boolean().default(false) }),
  output: z.object({ available: z.array(z.string()), missing: z.array(z.string()) }),
  category: 'fs.read',
  risk: 'read',
  timeoutMs: 120_000,
  summarize: () => 'Detect installed toolchains',
  async execute(i, ctx) {
    const list = await ctx.services.toolchains.detect(i.refresh);
    const lines = list.map((t) => (t.available ? `✓ ${t.name}: ${t.version ?? 'available'}` : `✗ ${t.name}: not available — ${t.hint}`));
    return { content: lines.join('\n'), data: { available: list.filter((t) => t.available).map((t) => t.name), missing: list.filter((t) => !t.available).map((t) => t.name) } };
  },
});

export const DEV_TOOLS = [runCommand, gitStatus, gitDiff, gitLog, gitBranches, gitCreateBranch, gitCommit, gitPush, createProject, inspectProject, detectToolchains];
