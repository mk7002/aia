import type { IpcChannel, IpcRequest, IpcResponse } from '@shared/ipc';
import type { FridayErrorInfo } from '@shared/types';

export class ApiError extends Error {
  constructor(readonly info: FridayErrorInfo) {
    super(info.message);
    this.name = 'ApiError';
  }
}

/** Typed IPC call. Throws ApiError with structured info on failure. */
export async function call<C extends IpcChannel>(channel: C, ...args: IpcRequest<C> extends void ? [] : [IpcRequest<C>]): Promise<IpcResponse<C>> {
  if (!window.friday) throw new ApiError({ category: 'internal', message: 'FRIDAY bridge is unavailable', retryable: false });
  const res = await window.friday.invoke(channel, args[0] as IpcRequest<C>);
  if (!res.ok) throw new ApiError(res.error);
  return res.data;
}

export function errorInfo(err: unknown): FridayErrorInfo {
  if (err instanceof ApiError) return err.info;
  return { category: 'internal', message: err instanceof Error ? err.message : String(err), retryable: false };
}
