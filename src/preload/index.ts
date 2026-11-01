import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { EVENT_CHANNEL, IPC_CHANNELS, type FridayApi } from '@shared/ipc';
import type { AgentEvent } from '@shared/types';

// Narrow bridge: the renderer can only invoke the declared channels and listen to agent
// events. No Node.js, filesystem or Electron APIs are exposed.
const allowed = new Set<string>(IPC_CHANNELS);

const api: FridayApi = {
  invoke(channel, req) {
    if (!allowed.has(channel)) return Promise.resolve({ ok: false, error: { category: 'validation', message: `Unknown channel ${String(channel)}`, retryable: false } });
    return ipcRenderer.invoke(channel, req);
  },
  onEvent(listener) {
    const wrapped = (_e: IpcRendererEvent, payload: AgentEvent) => listener(payload);
    ipcRenderer.on(EVENT_CHANNEL, wrapped);
    return () => {
      ipcRenderer.removeListener(EVENT_CHANNEL, wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('friday', api);
