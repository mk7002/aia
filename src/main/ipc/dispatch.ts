import type { IpcChannel } from '@shared/ipc';
import { IPC_CHANNELS } from '@shared/ipc';
import type { Result } from '@shared/types';
import { FridayError, toFridayError } from '../core/errors';
import type { Logger } from '../core/logger';
import { SCHEMAS, type createHandlers } from './handlers';

/**
 * Validate and dispatch one IPC request. Always resolves to a Result — errors are
 * converted to structured, redacted FridayErrorInfo rather than thrown across the bridge.
 */
export async function dispatch(handlers: ReturnType<typeof createHandlers>, logger: Logger, channel: string, req: unknown): Promise<Result<unknown>> {
  if (!(IPC_CHANNELS as readonly string[]).includes(channel)) {
    return { ok: false, error: new FridayError('validation', `Unknown channel ${channel}`).toInfo() };
  }
  const ch = channel as IpcChannel;
  const parsed = SCHEMAS[ch].safeParse(req ?? undefined);
  if (!parsed.success) {
    logger.warn('system', 'ipc.invalid', `Rejected invalid request on ${ch}`, { issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`) });
    return { ok: false, error: new FridayError('validation', 'Invalid request', { details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n') }).toInfo() };
  }
  try {
    const handler = handlers[ch] as (r: unknown) => unknown;
    const data = await handler(parsed.data);
    return { ok: true, data };
  } catch (err) {
    const fe = toFridayError(err);
    if (fe.category === 'internal' || fe.category === 'storage') logger.error('system', 'ipc.error', `${ch} failed: ${fe.message}`, { details: fe.details });
    return { ok: false, error: fe.toInfo() };
  }
}
