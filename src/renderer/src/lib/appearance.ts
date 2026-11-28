import { accentPalette } from '@shared/accent';
import type { AppearanceSettings } from '@shared/types';

const VARS = ['--accent', '--accent-strong', '--accent-contrast', '--accent-2'] as const;

/** Apply theme, accent (preset or custom colour) and font size to the document root. */
export function applyAppearance(a: Pick<AppearanceSettings, 'theme' | 'accent' | 'customAccent' | 'fontSize'> & { style?: AppearanceSettings['style'] }, root = document.documentElement): void {
  root.dataset.theme = a.theme;
  root.dataset.style = a.style ?? 'command';
  root.dataset.accent = a.accent;
  root.dataset.font = a.fontSize;
  if (a.accent === 'custom') {
    const p = accentPalette(a.customAccent, a.theme);
    const values = [p.accent, p.strong, p.contrast, p.accent2];
    VARS.forEach((v, i) => root.style.setProperty(v, values[i]!));
  } else {
    VARS.forEach((v) => root.style.removeProperty(v));
  }
}
