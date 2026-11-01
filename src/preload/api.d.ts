import type { FridayApi } from '../shared/ipc';

declare global {
  interface Window {
    friday: FridayApi;
  }
}

export {};
