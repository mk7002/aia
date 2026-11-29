import { isEngineeringSkill, parseSkillCommands } from '../skills/engineeringSkills';
import { skillDisplayName } from '@shared/engineering';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AgentEvent,
  AgentPhase,
  FridayErrorInfo,
  Message,
  MemoryRef,
  Task,
  ToolActivity,
  WebSource,
  ClaudeJobKind,
} from '@shared/types';
import { modelForProvider } from '@shared/models';
import { CancelledError, FridayError, isCancelled, toFridayError } from '../core/errors';
import type { Logger } from '../core/logger';
import { redact, redactValue } from '../core/redact';
import { estimateTokens, newId, truncate } from '../core/util';
import type { ConversationRepo, TaskRepo, UsageRepo } from '../db/repos';
import type { AIProvider, ChatTurn, ContentPart, GenerateResult } from '../providers/types';
import type { ToolRegistry } from '../tools/registry';
import { wrapUntrusted } from '../tools/registry';
import type { AgentRunRequest, AgentRunResult, ToolContext, ToolServices } from '../tools/types';
import type { ApprovalService } from './approvals';
import type { ContextBuilder } from './contextBuilder';
import { runClaudeCode } from '../providers/claudeCode/runner';
import { BRIDGE_SERVER_NAME, startToolBridge } from '../providers/claudeCode/toolBridge';
import type { ToolSpec } from '../providers/types';

const HISTORY_TOKEN_BUDGET = 40_000;
const MAX_ATTACHMENT_CHARS = 100_000;

export interface EngineDeps {
  provider: () => AIProvider;
  registry: ToolRegistry;
  context: ContextBuilder;
  approvals: ApprovalService;
  conversations: ConversationRepo;
  tasks: TaskRepo;
  /** Token usage ledger (optional so older test setups keep working). */
  usage?: UsageRepo;
  services: ToolServices;
  logger: Logger;
  emit: (e: AgentEvent) => void;
  workspaceDir: () => string;
  /** Claude Code (subscription) backend; used when settings.ai.provider === 'claude-code'. */
  claudeCode?: { binary: () => Promise<string | null>; cwd: string; model: () => string };
  /** The loaded memory chip's name (FRIDAY, JARVIS, …) for messages shown to the user. */
  assistantName?: () => string;
  /** Tracks what Claude is working on and the subscription limits it reports. */
  monitor?: { begin(job: { kind: ClaudeJobKind; title: string; conversationId?: string | null }): () => void; observeRateLimit(info: Record<string, unknown>): void };
}

export interface SendInput {
  conversationId: string;
  text: string;
  projectId?: string | null;
  attachments?: string[];
  /** Skills the user picked in the composer (already validated as enabled). */
  skills?: Array<{ id: string; name: string }>;
  /** Continue this Engineering Mode session (resume from its checkpoint). */
  engineeringSessionId?: string;
}

interface Run {
  id: string;
  conversationId: string;
  engineeringSessionId?: string;
  controller: AbortController;
  done: Promise<void>;
}

/**
 * The agent orchestrator. Each user message starts a bounded run:
 * retrieve context → call the model → execute validated, permission-checked tools →
 * feed results back → repeat until the model finishes, the iteration limit or the task
 * timeout is reached, or the user stops it. Tool-using runs are tracked as tasks.
 */
export class AgentEngine {
  private runs = new Map<string, Run>();
  /** Conversations started from the Quick Ask HUD (labelled as such in the Claude activity panel). */
  private quickAsk = new Set<string>();

  constructor(private readonly d: EngineDeps) {}

  activeRuns(): string[] {
    return [...this.runs.keys()];
  }

  private name(): string {
    return this.d.assistantName?.() ?? 'FRIDAY';
  }

  isRunning(conversationId: string): boolean {
    return [...this.runs.values()].some((r) => r.conversationId === conversationId);
  }

  /** Start a run; returns immediately with its id. */
  send(input: SendInput): { runId: string; done: Promise<void> } {
    const text = input.text.trim();
    if (!text) throw new FridayError('validation', 'Message is empty');
    if (text.length > 200_000) throw new FridayError('validation', 'Message is too long');
    if (this.isRunning(input.conversationId))
      throw new FridayError(
        'conflict',
        `${this.name()} is already working in this conversation. Stop it or wait for it to finish.`,
      );
    const conversation = this.d.conversations.get(input.conversationId);
    if (conversation.title === 'Quick Ask') this.quickAsk.add(conversation.id);
    const projectId = input.projectId !== undefined ? input.projectId : conversation.projectId;
    if (input.projectId !== undefined && input.projectId !== conversation.projectId)
      this.d.conversations.setProject(conversation.id, input.projectId);
    // "/friday-mode …" (or any /skill-id at the start) attaches that skill, like picking it in the composer.
    const enabled = this.d.services.skills.enabledIds();
    const commanded = parseSkillCommands(text, new Set(enabled.keys()), this.name());
    const skills = [...(input.skills ?? [])];
    for (const id of commanded) if (!skills.some((s) => s.id === id)) skills.push({ id, name: skillDisplayName(id, enabled.get(id) ?? id, this.name()) });
    const userMessage = this.d.conversations.addMessage({
      conversationId: conversation.id,
      role: 'user',
      text,
      status: 'complete',
      taskId: null,
      skills: skills.length ? skills.slice(0, 5) : undefined,
    });
    // Only placeholder titles are replaced; titles set by the user or by FRIDAY (routines) are kept.
    if (conversation.messageCount === 0 && ['New conversation', 'Quick Ask', 'Conversation', ''].includes(conversation.title)) {
      const title =
        text
          .split('\n')[0]!
          .replace(/^(hey\s+)?friday[,:]?\s*/i, '')
          .slice(0, 70) || 'Conversation';
      this.d.emit({
        type: 'conversation_updated',
        conversation: this.d.conversations.rename(
          conversation.id,
          title.charAt(0).toUpperCase() + title.slice(1),
        ),
      });
    }
    return this.start(conversation.id, projectId, userMessage, input.attachments ?? [], input.engineeringSessionId);
  }

  /** Re-run the last user message (after an error or cancellation). */
  retry(conversationId: string): { runId: string; done: Promise<void> } {
    if (this.isRunning(conversationId)) throw new FridayError('conflict', 'A run is already in progress');
    const msgs = this.d.conversations.messages(conversationId);
    const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
    if (!lastUser) throw new FridayError('validation', 'Nothing to retry');
    for (const m of msgs.slice(msgs.indexOf(lastUser) + 1)) {
      if (m.role === 'assistant' && m.status !== 'complete') this.d.conversations.deleteMessage(m.id);
    }
    const conversation = this.d.conversations.get(conversationId);
    return this.start(conversationId, conversation.projectId, lastUser, []);
  }

  stop(runId?: string): void {
    const targets = runId ? ([this.runs.get(runId)].filter(Boolean) as Run[]) : [...this.runs.values()];
    for (const r of targets) r.controller.abort(new CancelledError('Stopped by user'));
    if (targets.length)
      this.d.logger.info('task', 'run.stopped', `Stop requested for ${targets.length} run(s)`);
  }

  stopTask(taskId: string): boolean {
    const task = this.d.tasks.get(taskId);
    const run = [...this.runs.values()].find((r) => r.conversationId === task.conversationId);
    if (run) {
      run.controller.abort(new CancelledError('Task cancelled by user'));
      return true;
    }
    if (['pending', 'running', 'awaiting_approval'].includes(task.status))
      this.d.tasks.update(taskId, { status: 'cancelled' });
    return false;
  }

  async waitForIdle(): Promise<void> {
    await Promise.allSettled([...this.runs.values()].map((r) => r.done));
  }

  private start(
    conversationId: string,
    projectId: string | null,
    userMessage: Message,
    attachments: string[],
    engineeringSessionId?: string,
  ): { runId: string; done: Promise<void> } {
    const runId = newId();
    const controller = new AbortController();
    const run: Run = { id: runId, conversationId, controller, done: Promise.resolve(), engineeringSessionId };
    this.runs.set(runId, run);
    const conv = this.d.conversations.find(conversationId);
    const title = conv?.title ?? '';
    const kind: ClaudeJobKind = this.quickAsk.has(conversationId) ? 'quick_ask' : title.startsWith('⏰') ? 'routine' : 'chat';
    const endJob = this.d.monitor?.begin({ kind, title: !title || title === 'New conversation' || title === 'Quick Ask' ? userMessage.text.slice(0, 80) : title, conversationId });
    run.done = this.execute(run, projectId, userMessage, attachments)
      .catch((err) =>
        this.d.logger.error('system', 'run.crashed', `Agent run crashed: ${(err as Error).message}`, {
          stack: (err as Error).stack,
        }),
      )
      .finally(() => {
        this.runs.delete(runId);
        endJob?.();
      });
    return { runId, done: run.done };
  }

  private phase(run: Run, phase: AgentPhase, detail?: string): void {
    this.d.emit({ type: 'phase', runId: run.id, conversationId: run.conversationId, phase, detail });
  }

  private async buildHistory(conversationId: string, excludeId: string): Promise<ChatTurn[]> {
    const limit = this.d.services.settings().memory.historyMessages;
    const msgs = this.d.conversations
      .messages(conversationId, limit + 1)
      .filter((m) => m.id !== excludeId && m.status !== 'streaming');
    const turns: ChatTurn[] = [];
    let tokens = 0;
    for (const m of [...msgs].reverse()) {
      let text = m.text || (m.status === 'error' ? '(the previous response failed)' : '');
      if (m.role === 'assistant' && m.tools?.length) {
        const counts = new Map<string, number>();
        for (const t of m.tools) counts.set(t.tool, (counts.get(t.tool) ?? 0) + 1);
        text = `[Tools used in that turn: ${[...counts].map(([k, n]) => `${k}×${n}`).join(', ')}]\n${text}`;
      }
      if (!text.trim()) continue;
      const cost = estimateTokens(text);
      if (tokens + cost > HISTORY_TOKEN_BUDGET) break;
      tokens += cost;
      turns.unshift({ role: m.role, content: [{ type: 'text', text }] });
    }
    // The API requires alternating roles starting with user; merge or drop as needed.
    const merged: ChatTurn[] = [];
    for (const t of turns) {
      const last = merged[merged.length - 1];
      if (last && last.role === t.role) last.content.push(...t.content);
      else merged.push({ role: t.role, content: [...t.content] });
    }
    while (merged[0] && merged[0].role !== 'user') merged.shift();
    return merged;
  }

  private async readAttachments(paths: string[]): Promise<string> {
    const parts: string[] = [];
    for (const p of paths.slice(0, 10)) {
      try {
        const buf = await fs.readFile(p);
        if (buf.subarray(0, 8000).includes(0)) {
          parts.push(`Attachment ${path.basename(p)}: binary file, not included.`);
          continue;
        }
        parts.push(
          wrapUntrusted(truncate(redact(buf.toString('utf8')), MAX_ATTACHMENT_CHARS), `attached file ${p}`),
        );
      } catch (err) {
        parts.push(`Attachment ${path.basename(p)} could not be read: ${(err as Error).message}`);
      }
    }
    return parts.join('\n\n');
  }

  private async execute(
    run: Run,
    projectId: string | null,
    userMessage: Message,
    attachments: string[],
  ): Promise<void> {
    const { conversations, tasks, logger, registry } = this.d;
    const settings = this.d.services.settings();
    const chosenModel = modelForProvider(conversations.find(run.conversationId)?.model, settings.ai.provider);
    const signal = run.controller.signal;
    const timeout = setTimeout(
      () =>
        run.controller.abort(
          new FridayError(
            'timeout',
            `Task timeout reached (${Math.round(settings.agent.taskTimeoutMs / 60000)} min)`,
          ),
        ),
      settings.agent.taskTimeoutMs,
    );

    let taskId: string | null = null;
    let iterations = 0;
    const activities: ToolActivity[] = [];
    const sources: WebSource[] = [];
    const textParts: string[] = [];
    let refs: MemoryRef[] = [];
    let memoryIds: string[] = [];
    const usage = { inputTokens: 0, outputTokens: 0 };
    const failureCounts = new Map<string, number>();
    let finalStatus: 'complete' | 'error' | 'cancelled' = 'complete';
    let finalError: FridayErrorInfo | undefined;

    const ensureTask = (): string => {
      if (taskId) return taskId;
      const task = tasks.create({
        title: truncate(userMessage.text.split('\n')[0]!, 120),
        description: truncate(userMessage.text, 2000),
        conversationId: run.conversationId,
        projectId,
      });
      taskId = task.id;
      logger.info('task', 'task.created', `Task started: ${task.title}`, null, task.id);
      this.d.emit({ type: 'task_updated', runId: run.id, conversationId: run.conversationId, task });
      return task.id;
    };
    const emitTask = () => {
      if (taskId)
        this.d.emit({
          type: 'task_updated',
          runId: run.id,
          conversationId: run.conversationId,
          task: tasks.get(taskId),
        });
    };

    try {
      // 1–4. Understand the request and retrieve only relevant context.
      this.phase(run, 'searching_memory');
      const ctx = await this.d.context.build(userMessage.text, projectId, { skillIds: (userMessage.skills ?? []).map((s) => s.id) });
      refs = ctx.refs;
      memoryIds = ctx.memoryIds;
      if (refs.length)
        this.d.emit({ type: 'memory_used', runId: run.id, conversationId: run.conversationId, refs });

      // Engineering Mode: the task exists from the start and belongs to a session (new or resumed).
      const engineering = this.d.services.engineering?.();
      if (engineering && (run.engineeringSessionId || (userMessage.skills ?? []).some((s) => isEngineeringSkill(s.id)))) {
        const tid = ensureTask();
        engineering.attach(tid, {
          title: tasks.get(tid).title,
          conversationId: run.conversationId,
          projectId,
          sessionId: run.engineeringSessionId,
        });
      }

      const history = await this.buildHistory(run.conversationId, userMessage.id);
      const attachmentText = attachments.length ? await this.readAttachments(attachments) : '';
      const turns: ChatTurn[] = [
        ...history,
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `${ctx.contextBlock}\n\n${userMessage.text}${attachmentText ? `\n\n${attachmentText}` : ''}`,
            },
          ],
        },
      ];
      if (history.length && history[history.length - 1]!.role === 'user') {
        // Two consecutive user turns: fold the earlier one in.
        const prev = turns.splice(turns.length - 2, 1)[0]!;
        turns[turns.length - 1]!.content.unshift(...prev.content);
      }

      const toolSpecs = registry.specs();
      const cwd = projectId ? this.d.services.projects.get(projectId).path : this.d.workspaceDir();

      /** Execute one model-requested tool call: retry limit, permissions, approvals, activity tracking. */
      const executeTool = async (
        name: string,
        input: unknown,
        callSignal: AbortSignal = signal,
      ): Promise<{ content: string; isError: boolean }> => {
        if (signal.aborted) return { content: 'Cancelled by the user before this tool ran.', isError: true };
        const key = `${name}:${JSON.stringify(input)}`;
        const failures = failureCounts.get(key) ?? 0;
        if (failures >= settings.agent.maxToolRetries) {
          return {
            content: `This exact call already failed ${failures} times (retry limit). Do not repeat it; diagnose differently or report the blocker to the user.`,
            isError: true,
          };
        }
        if (failures > 0 && taskId) tasks.update(taskId, { retryCount: tasks.get(taskId).retryCount + 1 });
        const toolCtx: ToolContext = {
          taskId,
          conversationId: run.conversationId,
          projectId,
          cwd,
          signal: callSignal === signal ? signal : AbortSignal.any([signal, callSignal]),
          services: this.d.services,
          ensureTask,
          progress: (note) => this.phase(run, 'running_tool', note),
          agents: { run: (req, sig) => runAgent(req, sig) },
        };
        this.phase(run, 'running_tool', name);
        const res = await registry.execute(
          name,
          input,
          toolCtx,
          (req, sig, remember) => {
            this.phase(run, 'waiting_approval', req.summary);
            return this.d.approvals.request(run.id, req, sig, remember);
          },
          {
            onStart: (a) => {
              if (a.status === 'awaiting_approval') this.phase(run, 'waiting_approval', a.summary);
              this.d.emit({
                type: 'tool_started',
                runId: run.id,
                conversationId: run.conversationId,
                activity: a,
              });
            },
            onFinish: (a) =>
              this.d.emit({
                type: 'tool_finished',
                runId: run.id,
                conversationId: run.conversationId,
                activity: a,
              }),
          },
        );
        if (res.isError && res.activity.status === 'failed') failureCounts.set(key, failures + 1);
        activities.push(res.activity);
        emitTask();
        return { content: res.content || '(no output)', isError: res.isError };
      };

      /**
       * One specialist agent (Engineering Mode). A real model loop on the same backend, with its
       * own instructions and a restricted tool list; every call still goes through executeTool
       * (registry, permissions, approvals, audit log) for this run and task.
       */
      const runAgent = async (req: AgentRunRequest, agentSignal: AbortSignal): Promise<AgentRunResult> => {
        const allowed = new Set(req.allowedTools);
        const specs = toolSpecs.filter((t) => allowed.has(t.name));
        const sig = AbortSignal.any([signal, agentSignal]);
        let toolCalls = 0;
        const call = async (name: string, input: unknown, s: AbortSignal = sig) => {
          const short = name.replace(`mcp__${BRIDGE_SERVER_NAME}__`, '');
          if (!allowed.has(short)) return { content: `Refused: the ${req.role} agent cannot use ${short}.`, isError: true };
          if ((short === 'write_file' || short === 'edit_file') && req.canWrite) {
            const target = (input as { path?: unknown } | null)?.path;
            if (typeof target !== 'string' || !(await req.canWrite(path.resolve(cwd, target))))
              return { content: `Refused: ${String(target)} is not one of the files assigned to you. Report the change you need instead.`, isError: true };
          }
          toolCalls++;
          req.onToolCall?.(short);
          return executeTool(short, input, s);
        };
        const maxTurns = Math.min(settings.agent.maxIterations, 30);
        if (settings.ai.provider === 'claude-code') {
          const cc = this.d.claudeCode;
          const binary = cc ? await cc.binary() : null;
          if (!cc || !binary) throw new FridayError('credentials', 'Claude Code is not installed.');
          const bridge = await startToolBridge({ tools: specs, callTool: (n, i, s) => call(n, i, s) });
          try {
            const r = await runClaudeCode(
              {
                binary,
                cwd: cc.cwd,
                systemPrompt: `${req.system}\n\n---\n\n${CLAUDE_CODE_TOOL_NOTE}`,
                prompt: req.prompt,
                mcpConfig: bridge.mcpConfig(),
                model: modelForProvider(this.d.conversations.find(run.conversationId)?.model, 'claude-code') ?? (cc.model() || undefined),
                effort: settings.ai.effort,
                maxTurns,
                webResearch: false,
                toolTimeoutMs: settings.agent.taskTimeoutMs,
                signal: sig,
              },
              { onRateLimit: (info) => this.d.monitor?.observeRateLimit(info) },
            );
            this.d.usage?.record({ provider: 'claude-code', model: r.model ?? 'claude-code', ...r.usage, conversationId: run.conversationId, taskId });
            usage.inputTokens += r.usage.inputTokens;
            usage.outputTokens += r.usage.outputTokens;
            return { text: (r.texts.join('\n\n') || r.resultText).trim(), toolCalls, turns: toolCalls + 1 };
          } finally {
            await bridge.close();
          }
        }
        const provider = this.d.provider();
        const agentTurns: ChatTurn[] = [{ role: 'user', content: [{ type: 'text', text: req.prompt }] }];
        const texts: string[] = [];
        for (let turn = 1; ; turn++) {
          if (sig.aborted) throw sig.reason ?? new CancelledError();
          if (turn > maxTurns) {
            texts.push(`(Stopped after ${maxTurns} turns — the agent's work may be incomplete.)`);
            return { text: texts.join('\n\n').trim(), toolCalls, turns: turn - 1 };
          }
          const result = await provider.streamResponse(
            { model: chosenModel ?? settings.ai.model, system: req.system, messages: agentTurns, tools: specs, maxTokens: settings.ai.maxOutputTokens, effort: settings.ai.effort, webResearch: false, signal: sig },
            {},
          );
          usage.inputTokens += result.usage.inputTokens;
          usage.outputTokens += result.usage.outputTokens;
          this.d.usage?.record({ provider: 'anthropic', model: result.model, ...result.usage, conversationId: run.conversationId, taskId });
          const t = result.content.filter((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text').map((p) => p.text).join('');
          if (t.trim()) texts.push(t.trim());
          agentTurns.push({ role: 'assistant', content: result.content });
          if (result.stopReason === 'pause_turn') continue;
          const calls = result.content.filter((p): p is Extract<ContentPart, { type: 'tool_call' }> => p.type === 'tool_call');
          if (!calls.length || result.stopReason === 'refusal') return { text: texts.join('\n\n').trim(), toolCalls, turns: turn };
          if (result.stopReason === 'max_tokens') {
            agentTurns.push({ role: 'user', content: calls.map((c) => ({ type: 'tool_result' as const, toolCallId: c.id, isError: true, content: 'The tool input was cut off and was NOT executed. Use smaller steps.' })) });
            continue;
          }
          const results: ContentPart[] = [];
          for (const c of calls) {
            const res = await call(c.name, c.input);
            results.push({ type: 'tool_result', toolCallId: c.id, content: res.content, isError: res.isError });
          }
          agentTurns.push({ role: 'user', content: results });
        }
      };

      if (settings.ai.provider === 'claude-code') {
        await this.runViaClaudeCode({
          run,
          system: ctx.system,
          prompt: claudeCodePrompt(history, ctx.contextBlock, userMessage.text, attachmentText, this.name()),
          toolSpecs,
          executeTool,
          onText: (t) => textParts.push(t),
          onUsage: (u) => {
            usage.inputTokens += u.inputTokens;
            usage.outputTokens += u.outputTokens;
          },
          onTurns: (n) => {
            iterations = n;
            if (taskId) tasks.update(taskId, { iterations });
          },
          taskId: () => taskId,
          ensureTask,
        });
      } else {
        const provider = this.d.provider();
        let streamRetries = 0;

        // 5–13. Plan/execute/inspect loop, bounded by iterations and timeout.
        for (;;) {
          if (signal.aborted) throw signal.reason ?? new CancelledError();
          if (iterations >= settings.agent.maxIterations) {
            throw new FridayError(
              'internal',
              `Stopped after ${settings.agent.maxIterations} iterations (the configured limit).`,
              {
                suggestedAction:
                  `Review progress, then ask ${this.name()} to continue or raise the limit in Settings → Permissions.`,
                retryable: true,
              },
            );
          }
          iterations++;
          if (taskId) tasks.update(taskId, { iterations });
          this.phase(run, 'calling_model', iterations > 1 ? `step ${iterations}` : undefined);

          let streamedText = false;
          let result: GenerateResult;
          try {
            result = await provider.streamResponse(
              {
                model: chosenModel ?? settings.ai.model,
                system: ctx.system,
                messages: turns,
                tools: toolSpecs,
                maxTokens: settings.ai.maxOutputTokens,
                effort: settings.ai.effort,
                webResearch: settings.ai.webResearch,
                signal,
              },
              {
                onText: (delta) => {
                  if (!streamedText) this.phase(run, 'streaming');
                  streamedText = true;
                  this.d.emit({
                    type: 'text_delta',
                    runId: run.id,
                    conversationId: run.conversationId,
                    text: delta,
                  });
                },
                onThinking: () => this.phase(run, 'thinking'),
                onToolInputStart: (name) =>
                  this.phase(
                    run,
                    name === 'plan_task' || name === 'update_plan' ? 'thinking' : 'running_tool',
                    `preparing ${name}`,
                  ),
                onServerTool: (name) =>
                  this.phase(run, 'running_tool', name === 'web_search' ? 'searching the web' : name),
              },
            );
          } catch (err) {
            const fe = toFridayError(err);
            // One bounded re-issue for an interrupted stream that produced no visible output.
            if (fe.code === 'stream_interrupted' && !streamedText && streamRetries < 1 && !signal.aborted) {
              streamRetries++;
              logger.warn(
                'provider',
                'provider.stream_retry',
                `Stream interrupted; re-issuing once: ${fe.message}`,
                { details: fe.details },
                taskId,
              );
              iterations--;
              continue;
            }
            throw fe;
          }
          streamRetries = 0;
          usage.inputTokens += result.usage.inputTokens;
          usage.outputTokens += result.usage.outputTokens;
          this.d.usage?.record({ provider: 'anthropic', model: result.model, ...result.usage, conversationId: run.conversationId, taskId });
          sources.push(...result.sources);
          logger.info(
            'provider',
            'provider.response',
            `Model ${result.model} responded (${result.stopReason})`,
            {
              inputTokens: result.usage.inputTokens,
              outputTokens: result.usage.outputTokens,
              cacheReadTokens: result.usage.cacheReadTokens,
            },
            taskId,
          );

          const texts = result.content
            .filter((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text')
            .map((p) => p.text);
          if (texts.join('').trim()) textParts.push(texts.join(''));
          turns.push({ role: 'assistant', content: result.content });

          if (result.stopReason === 'refusal') {
            textParts.push(
              `_${this.name()}'s model declined to continue this request${result.stopDetail ? `: ${result.stopDetail}` : '.'}_`,
            );
            break;
          }
          if (result.stopReason === 'pause_turn') continue;

          const calls = result.content.filter(
            (p): p is Extract<ContentPart, { type: 'tool_call' }> => p.type === 'tool_call',
          );
          if (!calls.length) {
            if (result.stopReason === 'max_tokens')
              textParts.push(
                `_(The response reached the maximum output length and was cut off. Ask ${this.name()} to continue, or raise the limit in Settings → AI.)_`,
              );
            break;
          }

          // A truncated tool input can still look valid — never run it.
          if (result.stopReason === 'max_tokens') {
            turns.push({
              role: 'user',
              content: calls.map((c) => ({
                type: 'tool_result' as const,
                toolCallId: c.id,
                isError: true,
                content:
                  'The tool input was cut off by the output length limit and was NOT executed. Split the work into smaller steps (e.g. smaller files).',
              })),
            });
            continue;
          }

          const results: ContentPart[] = [];
          for (const call of calls) {
            const res = await executeTool(call.name, call.input);
            results.push({
              type: 'tool_result',
              toolCallId: call.id,
              content: res.content,
              isError: res.isError,
            });
          }
          turns.push({ role: 'user', content: results });
          if (signal.aborted) throw signal.reason ?? new CancelledError();
        }
      }
    } catch (err) {
      const fe = isCancelled(err)
        ? new CancelledError(err instanceof Error ? err.message : 'Stopped')
        : toFridayError(err);
      if (fe.category === 'cancelled') {
        finalStatus = 'cancelled';
        logger.info('task', 'run.cancelled', 'Run cancelled by user', null, taskId);
      } else {
        finalStatus = 'error';
        if (taskId) fe.taskId = taskId;
        finalError = fe.toInfo();
        logger.error(
          'task',
          'run.failed',
          `Run failed: ${fe.message}`,
          { category: fe.category, details: fe.details },
          taskId,
        );
      }
    } finally {
      clearTimeout(timeout);
    }

    // 14–15. Summarize, persist task outcome and memory usage.
    let text = textParts.join('\n\n').trim();
    if (finalStatus === 'cancelled')
      text = `${text}${text ? '\n\n' : ''}_Stopped by the user. No further actions were taken._`;
    if (taskId) {
      const status =
        finalStatus === 'complete'
          ? activities.some((a) => a.status === 'failed') && !text
            ? 'failed'
            : 'completed'
          : finalStatus === 'cancelled'
            ? 'cancelled'
            : 'failed';
      const report = this.executionReport(taskId, text);
      const task: Task = tasks.update(taskId, {
        status,
        error: finalError ?? null,
        finalReport: report,
        iterations,
      });
      this.d.services.skills.recordTaskOutcome(taskId, status === 'completed');
      this.d.services.engineering?.().taskFinished(taskId, status);
      this.d.services.knowledge?.()?.taskFinished(taskId);
      logger.info(
        'task',
        `task.${status}`,
        `Task ${status}: ${task.title}`,
        { iterations, tools: activities.length },
        taskId,
      );
      if (settings.memory.autoSave) {
        try {
          await this.d.services.memory.store.appendDaily(
            `Task ${status}: ${task.title} (${activities.length} tool calls${projectId ? `, project ${this.d.services.projects.get(projectId).name}` : ''})`,
          );
        } catch (err) {
          logger.warn('memory', 'daily.failed', `Could not write daily note: ${(err as Error).message}`);
        }
      }
      this.d.emit({ type: 'task_updated', runId: run.id, conversationId: run.conversationId, task });
    }
    if (projectId) {
      try {
        this.d.services.projects.touch(projectId);
      } catch {
        /* removed */
      }
    }

    const saved = conversations.addMessage({
      conversationId: run.conversationId,
      role: 'assistant',
      text,
      status: finalStatus === 'complete' ? 'complete' : finalStatus === 'cancelled' ? 'cancelled' : 'error',
      error: finalError,
      taskId,
      tools: activities,
      sources: dedupeSources(sources),
      memoryRefs: refs,
      usage,
    });
    this.d.services.memory.markUsed(memoryIds, saved.id);
    this.d.emit({ type: 'message_saved', runId: run.id, conversationId: run.conversationId, message: saved });
    this.phase(
      run,
      finalStatus === 'complete' ? 'finished' : finalStatus === 'cancelled' ? 'cancelled' : 'error',
    );
    this.d.emit({
      type: 'run_finished',
      runId: run.id,
      conversationId: run.conversationId,
      status: finalStatus,
      error: finalError,
    });
    this.d.emit({ type: 'conversation_updated', conversation: conversations.get(run.conversationId) });
  }

  /**
   * Drive one run through the local Claude Code CLI (Claude subscription). Claude Code runs the
   * agent loop; FRIDAY's tools are exposed to it through a private MCP bridge, so every tool call
   * still goes through FRIDAY's registry, permission engine, approvals and audit log.
   */
  private async runViaClaudeCode(o: {
    run: Run;
    system: string;
    prompt: string;
    toolSpecs: ToolSpec[];
    executeTool: (
      name: string,
      input: unknown,
      signal: AbortSignal,
    ) => Promise<{ content: string; isError: boolean }>;
    onText: (text: string) => void;
    onUsage: (u: { inputTokens: number; outputTokens: number }) => void;
    onTurns: (n: number) => void;
    taskId: () => string | null;
    ensureTask: () => string;
  }): Promise<void> {
    const cc = this.d.claudeCode;
    const settings = this.d.services.settings();
    const { logger } = this.d;
    if (!cc) throw new FridayError('config', 'The Claude Code provider is not available in this build.');
    const binary = await cc.binary();
    if (!binary) {
      throw new FridayError('credentials', 'Claude Code is not installed.', {
        suggestedAction:
          'Install Claude Code, run `claude` once in Terminal to sign in with your Claude account, then try again — or switch to an API key in Settings → AI.',
      });
    }
    // claude.ai connectors the user enabled: Claude Code loads them, and asks FRIDAY before each call.
    const connectors = this.d.services.connectors?.();
    const withConnectors = !!connectors?.enabledClaudeAi().length;
    const bridge = await startToolBridge({
      tools: withConnectors ? [...o.toolSpecs, PERMISSION_TOOL_SPEC] : o.toolSpecs,
      callTool: (name, input, sig) =>
        withConnectors && name === PERMISSION_TOOL_SPEC.name ? this.connectorPermission(o.run, o.ensureTask, input, sig) : o.executeTool(name, input, sig),
    });
    let turns = 1;
    let bridgeStatus: string | null = null;
    try {
      this.phase(o.run, 'calling_model', 'via Claude Code');
      let streamed = false;
      const result = await runClaudeCode(
        {
          binary,
          cwd: cc.cwd,
          systemPrompt: `${o.system}\n\n---\n\n${CLAUDE_CODE_TOOL_NOTE}`,
          prompt: o.prompt,
          mcpConfig: bridge.mcpConfig(),
          model: modelForProvider(this.d.conversations.find(o.run.conversationId)?.model, 'claude-code') ?? (cc.model() || undefined),
          effort: settings.ai.effort,
          maxTurns: settings.agent.maxIterations,
          webResearch: settings.ai.webResearch,
          toolTimeoutMs: settings.agent.taskTimeoutMs,
          signal: o.run.controller.signal,
          permissionTool: withConnectors ? `mcp__${BRIDGE_SERVER_NAME}__${PERMISSION_TOOL_SPEC.name}` : undefined,
        },
        {
          onInit: ({ model, mcpStatus }) => {
            bridgeStatus = mcpStatus;
            logger.info(
              'provider',
              'claude_code.started',
              `Claude Code session started (${model ?? 'default model'}, tool bridge ${mcpStatus ?? 'missing'})`,
              null,
              o.taskId(),
            );
          },
          onText: (delta) => {
            if (!streamed) this.phase(o.run, 'streaming');
            streamed = true;
            this.d.emit({
              type: 'text_delta',
              runId: o.run.id,
              conversationId: o.run.conversationId,
              text: delta,
            });
          },
          onThinking: () => this.phase(o.run, 'thinking'),
          onRateLimit: (info) => this.d.monitor?.observeRateLimit(info),
          onToolStart: (name) => {
            o.onTurns(++turns);
            const short = name.replace(`mcp__${BRIDGE_SERVER_NAME}__`, '');
            this.phase(
              o.run,
              short === 'plan_task' || short === 'update_plan' ? 'thinking' : 'running_tool',
              `preparing ${short}`,
            );
          },
          onRetry: (r) =>
            this.phase(o.run, 'calling_model', `retrying (${r.error}, attempt ${r.attempt}/${r.maxRetries})`),
        },
      );
      for (const t of result.texts) o.onText(t);
      o.onUsage(result.usage);
      this.d.usage?.record({ provider: 'claude-code', model: result.model ?? 'claude-code', ...result.usage, conversationId: o.run.conversationId, taskId: o.taskId() });
      logger.info(
        'provider',
        'provider.response',
        `Claude Code finished (${result.subtype || 'ok'})`,
        { model: result.model, ...result.usage, permissionDenials: result.permissionDenials },
        o.taskId(),
      );
      if (bridgeStatus && bridgeStatus !== 'connected') {
        logger.error(
          'provider',
          'claude_code.bridge',
          `FRIDAY tool bridge status: ${bridgeStatus}`,
          null,
          o.taskId(),
        );
        o.onText(
          `_Warning: Claude Code could not connect to FRIDAY's tools (status: ${bridgeStatus}), so no actions were taken._`,
        );
      }
      if (result.subtype === 'error_max_turns') {
        throw new FridayError(
          'internal',
          `Stopped after ${settings.agent.maxIterations} turns (the configured limit).`,
          {
            suggestedAction:
              `Review progress, then ask ${this.name()} to continue or raise the limit in Settings → Permissions.`,
            retryable: true,
          },
        );
      }
    } finally {
      await bridge.close();
    }
  }

  /**
   * Claude Code's permission prompt for a tool it may not run on its own (a claude.ai connector's
   * tool). Enabled connectors' reads are allowed; anything that changes data needs the user's
   * approval; everything else is denied. Every decision is recorded in the task and activity log.
   */
  private async connectorPermission(run: Run, ensureTask: () => string, raw: unknown, signal: AbortSignal): Promise<{ content: string; isError: boolean }> {
    const req = (raw ?? {}) as { tool_name?: string; input?: Record<string, unknown> };
    const toolName = String(req.tool_name ?? '');
    const input = req.input ?? {};
    const reply = (allow: boolean, message: string) => ({
      content: JSON.stringify(allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message }),
      isError: false,
    });
    if (toolName.startsWith(`mcp__${BRIDGE_SERVER_NAME}__`)) return reply(true, '');
    const connectors = this.d.services.connectors?.();
    const d = connectors?.claudeCodeConnectorDecision(toolName) ?? { action: 'deny' as const, server: null, access: 'write' as const, reason: 'Connectors are not available.', remote: toolName };
    const { tasks, logger } = this.d;
    if (d.action === 'deny') {
      logger.warn('permission', 'connector.denied', `Denied ${toolName}: ${d.reason}`, null, null);
      return reply(false, `${d.reason} Do not try to work around this.`);
    }
    const taskId = ensureTask();
    const summary = `${d.server!.name}: ${d.remote}${Object.keys(input).length ? ` ${truncate(JSON.stringify(redactValue(input)), 200)}` : ''}`;
    const risk = d.access === 'read' ? 'read' : d.access === 'destructive' ? 'destructive' : 'external';
    const exec = tasks.startTool({ taskId, conversationId: run.conversationId, tool: toolName, input: redactValue(input), risk, status: d.action === 'ask' ? 'awaiting_approval' : 'running' });
    const activity = { id: exec.id, tool: toolName, summary, status: exec.status, risk, startedAt: exec.createdAt } as ToolActivity;
    this.d.emit({ type: 'tool_started', runId: run.id, conversationId: run.conversationId, activity });
    let allowed = d.action === 'allow';
    if (d.action === 'ask') {
      this.phase(run, 'waiting_approval', summary);
      try {
        allowed = await this.d.approvals.request(
          run.id,
          { taskId, conversationId: run.conversationId, tool: toolName, summary, reason: `${d.reason} (${d.server!.name} connector via Claude Code)`, risk, input: { ...(redactValue(input) as object), preview: truncate(JSON.stringify(redactValue(input), null, 2), 6000) } },
          signal,
        );
      } catch {
        allowed = false;
      }
    }
    const status = allowed ? 'succeeded' : 'denied';
    tasks.finishTool(exec.id, { status, output: allowed ? 'Allowed. Claude Code ran this connector tool; its result went straight back to Claude (not seen by FRIDAY).' : null, error: allowed ? null : 'Denied by the user' });
    this.d.emit({ type: 'tool_finished', runId: run.id, conversationId: run.conversationId, activity: { ...activity, status, finishedAt: new Date().toISOString() } });
    logger.info('tool', allowed ? 'connector.allowed' : 'connector.denied', `${allowed ? 'Allowed' : 'Denied'} ${summary}`, { access: d.access }, taskId);
    return reply(allowed, allowed ? '' : 'The user denied this action. Do not retry it or work around it.');
  }

  /** A factual report assembled from recorded tool executions — not from model claims. */
  executionReport(taskId: string, summary: string): string {
    const { tasks } = this.d;
    const tools = tasks.tools(taskId);
    const changes = tasks.fileChanges(taskId);
    const approvals = tasks.approvals({ taskId });
    const commands = tools.filter((t) => t.tool === 'run_command' || t.tool.startsWith('git_'));
    const lines: string[] = ['## Execution report', ''];
    lines.push(`Recorded by FRIDAY from actual tool executions (${tools.length} tool calls).`, '');
    if (changes.length) {
      lines.push('### Files created or changed');
      for (const c of changes) lines.push(`- ${c.kind}: \`${c.path}\`${c.detail ? ` — ${c.detail}` : ''}`);
      lines.push('');
    }
    if (commands.length) {
      lines.push('### Commands executed');
      for (const c of commands) {
        const input = c.input as { program?: string; args?: string[] } | null;
        const cmd =
          c.tool === 'run_command' && input?.program
            ? [input.program, ...(input.args ?? [])].join(' ')
            : c.tool;
        const outcome =
          c.status === 'succeeded'
            ? `exit ${c.exitCode ?? 0}`
            : c.status === 'failed'
              ? `FAILED${c.exitCode != null ? ` (exit ${c.exitCode})` : ''}`
              : c.status.toUpperCase();
        lines.push(
          `- \`${cmd}\` → ${outcome}${c.durationMs != null ? ` in ${(c.durationMs / 1000).toFixed(1)}s` : ''}`,
        );
      }
      lines.push('');
    }
    const denied = tools.filter((t) => t.status === 'denied');
    if (approvals.length || denied.length) {
      lines.push('### Approvals');
      for (const a of approvals) lines.push(`- ${a.status}: ${a.summary}`);
      for (const t of denied.filter((t) => !approvals.some((a) => a.tool === t.tool)))
        lines.push(`- denied by policy: ${t.tool} — ${t.error ?? ''}`);
      lines.push('');
    }
    const failed = tools.filter((t) => t.status === 'failed');
    if (failed.length) {
      lines.push('### Failures');
      for (const f of failed) lines.push(`- ${f.tool}: ${truncate(f.error ?? 'failed', 200)}`);
      lines.push('');
    }
    const engineering = this.d.services.engineering?.().reportSection(taskId);
    if (engineering) lines.push(engineering, '');
    if (summary) lines.push('### FRIDAY summary', '', summary);
    return lines.join('\n');
  }
}

function dedupeSources(s: WebSource[]): WebSource[] {
  const seen = new Set<string>();
  return s.filter((x) => (seen.has(x.url) ? false : (seen.add(x.url), true)));
}

/** FRIDAY's answer to Claude Code permission prompts (claude.ai connectors). */
const PERMISSION_TOOL_SPEC: ToolSpec = {
  name: 'connector_permission',
  description: 'Internal: FRIDAY decides whether Claude Code may run a connector tool. Not for direct use.',
  inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name'] },
};

const CLAUDE_CODE_TOOL_NOTE = `# Tool access in this session
You are running inside Claude Code as FRIDAY's reasoning engine. Your only tools are FRIDAY's tools, served by the MCP server "${BRIDGE_SERVER_NAME}" and named mcp__${BRIDGE_SERVER_NAME}__<tool> (for example mcp__${BRIDGE_SERVER_NAME}__read_file).
Whenever these instructions mention a tool such as plan_task, run_command or memory_save, call it as mcp__${BRIDGE_SERVER_NAME}__plan_task, mcp__${BRIDGE_SERVER_NAME}__run_command, and so on.
Tool calls may pause while FRIDAY asks the user for approval; a denial is final. Never claim to have done something without a tool result showing it.`;

/** Claude Code receives one prompt per run: a bounded transcript of earlier turns plus the current request. */
export function claudeCodePrompt(
  history: ChatTurn[],
  contextBlock: string,
  text: string,
  attachments: string,
  assistant = 'FRIDAY',
): string {
  const transcript = history
    .map(
      (t) =>
        `${t.role === 'user' ? 'User' : assistant}: ${t.content
          .map((p) => (p.type === 'text' ? p.text : ''))
          .join('\n')
          .trim()}`,
    )
    .filter((l) => l.trim() !== 'User:' && l.trim() !== `${assistant}:`)
    .join('\n\n');
  return [
    transcript ? `<conversation_history>\n${transcript}\n</conversation_history>` : '',
    contextBlock,
    `<current_request>\n${text}\n</current_request>`,
    attachments,
  ]
    .filter(Boolean)
    .join('\n\n');
}
