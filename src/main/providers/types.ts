// Provider-neutral model interface. The agent engine depends only on these types,
// so additional providers can be added without changing the orchestrator.
import type { z } from 'zod';
import type { Effort, WebSource } from '@shared/types';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolCallId: string; content: string; isError?: boolean }
  /**
   * Provider-specific block that must be passed back unchanged within a run
   * (e.g. thinking blocks, server-side web search results). Never shown to the user verbatim.
   */
  | { type: 'opaque'; provider: string; kind: string; block: unknown };

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: ContentPart[];
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool input (object type). */
  inputSchema: Record<string, unknown>;
}

export interface GenerateRequest {
  model: string;
  system: string;
  messages: ChatTurn[];
  tools?: ToolSpec[];
  maxTokens: number;
  effort?: Effort;
  /** Enable provider-hosted web research tools when the provider supports them. */
  webResearch?: boolean;
  signal?: AbortSignal;
}

export type StopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'pause_turn' | 'stop_sequence' | 'other';

export interface GenerateResult {
  content: ContentPart[];
  stopReason: StopReason;
  stopDetail?: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  sources: WebSource[];
}

export interface StreamHandlers {
  onText?: (delta: string) => void;
  onThinking?: () => void;
  onToolInputStart?: (name: string) => void;
  onServerTool?: (name: string, query?: string) => void;
}

export interface ProviderCapabilities {
  streaming: boolean;
  tools: boolean;
  structuredOutput: boolean;
  effortLevels: Effort[];
  webResearch: boolean;
  maxOutputTokens: number;
}

export interface ModelInfo {
  id: string;
  displayName: string;
}

export interface ValidationResult {
  ok: boolean;
  message: string;
  model?: string;
}

export interface AIProvider {
  readonly id: string;
  getProviderCapabilities(model: string): ProviderCapabilities;
  /** Contacts the provider to verify credentials and that the model exists. */
  validateConfiguration(model: string, signal?: AbortSignal): Promise<ValidationResult>;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  generateResponse(req: GenerateRequest): Promise<GenerateResult>;
  streamResponse(req: GenerateRequest, handlers: StreamHandlers): Promise<GenerateResult>;
  generateStructuredOutput<T>(req: Omit<GenerateRequest, 'tools'>, schema: z.ZodType<T>): Promise<T>;
}
