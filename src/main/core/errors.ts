import type { ErrorCategory, FridayErrorInfo } from '@shared/types';
import { redact } from './redact';

export interface FridayErrorOptions {
  details?: string;
  retryable?: boolean;
  suggestedAction?: string;
  taskId?: string;
  tool?: string;
  /** Machine-readable sub-code, e.g. "stream_interrupted". */
  code?: string;
  cause?: unknown;
}

/** Structured application error. All errors crossing a module boundary should be FridayErrors. */
export class FridayError extends Error {
  readonly category: ErrorCategory;
  readonly details?: string;
  readonly retryable: boolean;
  readonly suggestedAction?: string;
  readonly code?: string;
  taskId?: string;
  tool?: string;

  constructor(category: ErrorCategory, message: string, opts: FridayErrorOptions = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'FridayError';
    this.category = category;
    this.details = opts.details;
    this.retryable = opts.retryable ?? false;
    this.suggestedAction = opts.suggestedAction;
    this.code = opts.code;
    this.taskId = opts.taskId;
    this.tool = opts.tool;
  }

  toInfo(): FridayErrorInfo {
    return {
      category: this.category,
      message: redact(this.message),
      details: this.details ? redact(this.details) : undefined,
      retryable: this.retryable,
      suggestedAction: this.suggestedAction,
      taskId: this.taskId,
      tool: this.tool,
    };
  }
}

export class CancelledError extends FridayError {
  constructor(message = 'Operation cancelled') {
    super('cancelled', message);
  }
}

export function isCancelled(err: unknown): boolean {
  return (
    err instanceof CancelledError ||
    (err instanceof FridayError && err.category === 'cancelled') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

/** Convert any thrown value into a FridayError without leaking secrets. */
export function toFridayError(err: unknown, fallback: ErrorCategory = 'internal'): FridayError {
  if (err instanceof FridayError) return err;
  if (err instanceof Error && err.name === 'AbortError') return new CancelledError();
  if (err instanceof Error) {
    return new FridayError(fallback, err.message || 'Unexpected error', {
      details: err.stack ? redact(err.stack) : undefined,
      cause: err,
    });
  }
  return new FridayError(fallback, typeof err === 'string' ? err : 'Unexpected error');
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CancelledError();
}
