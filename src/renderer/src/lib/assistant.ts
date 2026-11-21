import { useApp } from '../state/store';

/**
 * The assistant's name: the loaded memory chip (FRIDAY, JARVIS, …), uppercase like the sidebar.
 * "FRIDAY" in the UI means the app itself only where it talks about the program, its data folder or install.
 * The window reloads when another chip is loaded, so reading the store at render time is enough.
 */
export const ai = (): string => (useApp.getState().info?.chip.name ?? 'FRIDAY').toUpperCase();
