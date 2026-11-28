import { call } from './api';

/**
 * Copy text to the clipboard. Goes through the main process: the window denies all browser
 * permission requests (including clipboard access), so navigator.clipboard fails in FRIDAY.
 */
export async function copyText(text: string): Promise<void> {
  await call('app:copy', { text });
}
