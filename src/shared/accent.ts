/**
 * Accent colours. Presets are hand-tuned in styles.css; a custom colour is turned into the same
 * set of variables here, nudged lighter (dark theme) or darker (light theme) until it reads clearly
 * against the background (WCAG contrast ≥ 4.5 for accent text).
 */

export type AccentPreset = 'cyan' | 'blue' | 'violet';
export const ACCENT_PRESETS: Record<AccentPreset, string> = { cyan: '#22d3ee', blue: '#60a5fa', violet: '#a78bfa' };

/** Suggested custom colours shown as swatches. */
export const ACCENT_SUGGESTIONS = ['#10b981', '#14b8a6', '#84cc16', '#f59e0b', '#f97316', '#f43f5e', '#ec4899', '#6366f1'];

export const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const BACKGROUND = { dark: '#07080b', light: '#f3f4f7' } as const;
const MIN_CONTRAST = 4.5;

type RGB = [number, number, number];
type HSL = [number, number, number];

export function normalizeHex(raw: string): string | null {
  let v = raw.trim().replace(/^#?/, '#');
  if (/^#[0-9a-fA-F]{3}$/.test(v)) v = `#${[...v.slice(1)].map((c) => c + c).join('')}`;
  return HEX_RE.test(v) ? v.toLowerCase() : null;
}

const hexToRgb = (hex: string): RGB => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as RGB;
const rgbToHex = (rgb: RGB): string => `#${rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('')}`;

function rgbToHsl([r, g, b]: RGB): HSL {
  const [rr, gg, bb] = [r / 255, g / 255, b / 255];
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === rr ? (gg - bb) / d + (gg < bb ? 6 : 0) : max === gg ? (bb - rr) / d + 2 : (rr - gg) / d + 4;
  return [h * 60, s * 100, l * 100];
}

function hslToRgb([h, s, l]: HSL): RGB {
  const ss = s / 100;
  const ll = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = ss * Math.min(ll, 1 - ll);
  const f = (n: number) => ll - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

const hsl = (h: number, s: number, l: number): string => rgbToHex(hslToRgb([((h % 360) + 360) % 360, s, Math.min(100, Math.max(0, l))]));

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as RGB;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

export interface AccentPalette {
  accent: string;
  strong: string;
  /** Text on an accent-filled button. */
  contrast: string;
  /** Gradient partner (hue-shifted). */
  accent2: string;
  /** The colour had to be lightened/darkened to stay readable on this theme. */
  adjusted: boolean;
}

export function accentPalette(input: string, theme: 'dark' | 'light'): AccentPalette {
  const hex = normalizeHex(input) ?? ACCENT_PRESETS.cyan;
  const [h, s, l0] = rgbToHsl(hexToRgb(hex));
  const bg = BACKGROUND[theme];
  let l = l0;
  let accent = hex;
  const step = theme === 'dark' ? 1 : -1;
  while (contrast(accent, bg) < MIN_CONTRAST && (theme === 'dark' ? l < 100 : l > 0)) {
    l += step;
    accent = hsl(h, s, l);
  }
  const strong = hsl(h, s, theme === 'dark' ? l - 8 : l - 7);
  const onAccent = contrast(accent, '#ffffff') >= contrast(accent, '#06080d') ? '#ffffff' : '#06080d';
  const accent2 = hsl(h + 40, Math.max(s, 60), theme === 'dark' ? Math.max(l, 70) : Math.min(l, 45));
  return { accent, strong, contrast: onAccent, accent2, adjusted: Math.abs(l - l0) >= 3 };
}

/** The colour that represents an appearance setting (for avatars and swatches). */
export function accentHex(a: { accent: AccentPreset | 'custom'; customAccent?: string }): string {
  return a.accent === 'custom' ? (normalizeHex(a.customAccent ?? '') ?? ACCENT_PRESETS.cyan) : ACCENT_PRESETS[a.accent];
}
