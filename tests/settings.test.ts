import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SettingsService } from '../src/main/core/settings';
import { tempEnv, type TempEnv } from './helpers/env';

let env: TempEnv;
afterEach(() => env?.cleanup());

describe('settings persistence', () => {
  it('writes defaults split across settings/providers/permissions without secrets', async () => {
    env = tempEnv();
    const s = new SettingsService(env.paths);
    await s.load();
    const providers = JSON.parse(readFileSync(env.paths.providersFile, 'utf8'));
    expect(providers.model).toBe(DEFAULT_SETTINGS.ai.model);
    expect(JSON.stringify(providers)).not.toMatch(/key/i);
    expect(JSON.parse(readFileSync(env.paths.permissionsFile, 'utf8')).autonomy).toBe('balanced');
    expect(JSON.parse(readFileSync(env.paths.settingsFile, 'utf8')).ai).toBeUndefined();
  });

  it('persists updates and reloads them', async () => {
    env = tempEnv();
    const s = new SettingsService(env.paths);
    await s.load();
    await s.update({ ai: { effort: 'max' }, permissions: { autonomy: 'cautious' }, appearance: { accent: 'violet' } });
    const reloaded = new SettingsService(env.paths);
    const v = await reloaded.load();
    expect(v.ai.effort).toBe('max');
    expect(v.permissions.autonomy).toBe('cautious');
    expect(v.appearance.accent).toBe('violet');
  });

  it('rejects invalid updates without changing anything', async () => {
    env = tempEnv();
    const s = new SettingsService(env.paths);
    await s.load();
    await expect(s.update({ ai: { maxRetries: 99 } })).rejects.toThrow(/Invalid settings/);
    await expect(s.update({ ai: { model: 'bad model; rm -rf' } })).rejects.toThrow(/Invalid settings/);
    expect(s.get().ai.maxRetries).toBe(2);
  });

  it('recovers from a corrupted settings file and preserves the original', async () => {
    env = tempEnv();
    mkdirSync(env.paths.config, { recursive: true });
    writeFileSync(env.paths.providersFile, '{ not json');
    const s = new SettingsService(env.paths);
    const v = await s.load();
    expect(v.ai.model).toBe(DEFAULT_SETTINGS.ai.model);
    expect(s.warnings[0]).toMatch(/not valid JSON/);
    expect(readdirSync(env.paths.config).some((f) => f.startsWith('providers.json.invalid-'))).toBe(true);
  });

  it('falls back to defaults when values are out of range', async () => {
    env = tempEnv();
    mkdirSync(env.paths.config, { recursive: true });
    writeFileSync(env.paths.permissionsFile, JSON.stringify({ autonomy: 'yolo' }));
    const s = new SettingsService(env.paths);
    const v = await s.load();
    expect(v.permissions.autonomy).toBe('balanced');
    expect(s.warnings[0]).toMatch(/reset to defaults/);
  });

  it('accepts the sample configuration shipped in examples/config', async () => {
    env = tempEnv();
    mkdirSync(env.paths.config, { recursive: true });
    for (const f of ['settings.json', 'providers.json', 'permissions.json']) copyFileSync(path.join(__dirname, '..', 'examples', 'config', f), path.join(env.paths.config, f));
    const s = new SettingsService(env.paths);
    const v = await s.load();
    expect(s.warnings).toEqual([]);
    expect(v.workspace.authorizedDirectories).toHaveLength(2);
  });
});
