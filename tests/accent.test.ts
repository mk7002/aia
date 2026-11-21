import { writeFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { accentHex, accentPalette, contrast, normalizeHex } from '../src/shared/accent';
import { SettingsService } from '../src/main/core/settings';
import { tempEnv, type TempEnv } from './helpers/env';

let env: TempEnv | undefined;
afterEach(() => env?.cleanup());

describe('custom accent colours', () => {
  it('normalizes hex input', () => {
    expect(normalizeHex('10B981')).toBe('#10b981');
    expect(normalizeHex('#f80')).toBe('#ff8800');
    expect(normalizeHex(' #12345 ')).toBeNull();
    expect(normalizeHex('red')).toBeNull();
  });

  it('keeps every colour readable on both themes (WCAG ≥ 4.5) and says when it adjusted one', () => {
    const colours = [
      '#10b981',
      '#f59e0b',
      '#f43f5e',
      '#6366f1',
      '#1e3a8a',
      '#000000',
      '#ffffff',
      '#fde047',
      '#808080',
      '#7f1d1d',
    ];
    for (const c of colours) {
      const dark = accentPalette(c, 'dark');
      const light = accentPalette(c, 'light');
      expect(contrast(dark.accent, '#07080b'), `${c} on dark`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(light.accent, '#f3f4f7'), `${c} on light`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark.accent, dark.contrast), `button text on ${c}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(light.accent, light.contrast), `button text on ${c} (light)`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
    // A bright colour is used as is on dark; a deep navy is lifted.
    expect(accentPalette('#10b981', 'dark')).toMatchObject({ accent: '#10b981', adjusted: false });
    expect(accentPalette('#1e3a8a', 'dark').adjusted).toBe(true);
    expect(accentPalette('#fde047', 'light').adjusted).toBe(true);
    expect(accentHex({ accent: 'custom', customAccent: '#ABCDEF' })).toBe('#abcdef');
    expect(accentHex({ accent: 'violet' })).toBe('#a78bfa');
  });

  it('saves a custom accent and rejects invalid colours', async () => {
    env = tempEnv();
    const s = new SettingsService(env.paths);
    const v = await s.load();
    expect(v.appearance).toMatchObject({ accent: 'cyan', customAccent: '#10b981' });
    await s.update({ appearance: { accent: 'custom', customAccent: '#f97316' } });
    expect((await new SettingsService(env.paths).load()).appearance).toMatchObject({
      accent: 'custom',
      customAccent: '#f97316',
    });
    await expect(s.update({ appearance: { customAccent: 'orange' } })).rejects.toThrow(/Invalid settings/);
  });

  it('upgrades settings files written before custom colours existed', async () => {
    env = tempEnv();
    await new SettingsService(env.paths).load();
    writeFileSync(
      env.paths.settingsFile,
      JSON.stringify({
        appearance: { theme: 'light', accent: 'blue', fontSize: 'large', sidebarCollapsed: false },
      }),
    );
    const v = await new SettingsService(env.paths).load();
    expect(v.appearance).toMatchObject({
      theme: 'light',
      accent: 'blue',
      customAccent: '#10b981',
      fontSize: 'large',
    });
  });
});
