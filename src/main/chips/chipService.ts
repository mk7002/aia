import { promises as fs } from 'node:fs';
import { accentHex } from '@shared/accent';
import path from 'node:path';
import type { AppearanceSettings, ChipInfo } from '@shared/types';
import { FridayError } from '../core/errors';
import { dataPaths } from '../core/paths';
import { newId, nowIso } from '../core/util';
import { SettingsService } from '../core/settings';
import { BrainStore, slugify } from '../brain/brainStore';
import { copyDataDir, looksLikeFridayData } from '../backup/dataFolder';
import type { FridayApp } from '../services/app';
import { isInside } from '../security/pathGuard';
import { ChipLibrary } from './chipLibrary';
import { CHIP_FILE, ensureChipManifest, readChipManifest, validateChipName, writeChipManifest } from './chip';

export interface ChipServiceDeps {
  library: ChipLibrary;
  /** Open a chip (data folder) as a running FridayApp. */
  createApp: (dataDir: string, chipName?: string) => Promise<FridayApp>;
  /** Where new chips are created when no location is chosen (e.g. ~/FRIDAY-Chips). */
  defaultChipsDir: string;
  /** Called after a different chip has been loaded (e.g. reload the window). */
  onLoaded?: (app: FridayApp) => void;
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(
    () => true,
    () => false,
  );
}

async function isEmptyOrMissing(dir: string): Promise<boolean> {
  try {
    return (await fs.readdir(dir)).filter((n) => n !== '.DS_Store').length === 0;
  } catch {
    return true;
  }
}

/** First free folder among base, base-2, base-3, … */
async function uniqueDir(base: string): Promise<string> {
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? base : `${base}-${i}`;
    if (await isEmptyOrMissing(candidate)) return candidate;
  }
  throw new FridayError('conflict', `Could not find a free folder name near ${base}`);
}

/** Replace the assistant's name in SOUL.md / AGENTS.md (keeps a backup of each). */
async function renameInBrain(store: BrainStore, from: string, to: string): Promise<void> {
  if (from === to) return;
  const word = new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
  for (const rel of ['SOUL.md', 'AGENTS.md']) {
    const text = await store.readOptional(rel);
    if (text && word.test(text)) await store.write(rel, text.replace(word, to));
  }
}

/**
 * Memory chips: each chip is a self-contained data folder (memory, personality, rules, skills,
 * conversations, settings) with a chip.json identity. Exactly one chip is loaded at a time;
 * loading another hot-swaps the running FridayApp. Credentials live outside chips and are shared.
 */
export class ChipService {
  private current!: FridayApp;
  private swapping = false;

  constructor(private readonly d: ChipServiceDeps) {}

  get app(): FridayApp {
    return this.current;
  }

  async start(initialDir: string): Promise<FridayApp> {
    await this.d.library.load();
    this.current = await this.d.createApp(initialDir);
    await this.d.library.setActive(this.current.paths.root);
    return this.current;
  }

  async list(): Promise<ChipInfo[]> {
    const active = this.current.paths.root;
    const out: ChipInfo[] = [];
    for (const e of this.d.library.entries()) {
      const manifest = await readChipManifest(e.path);
      const available = await looksLikeFridayData(e.path);
      let accent: AppearanceSettings['accent'] | null = null;
      let accentColor: string | null = null;
      try {
        const s = JSON.parse(await fs.readFile(path.join(e.path, 'config', 'settings.json'), 'utf8')) as { appearance?: { accent?: AppearanceSettings['accent']; customAccent?: string } };
        accent = s.appearance?.accent ?? null;
        if (accent && (accent !== 'custom' || /^#[0-9a-fA-F]{6}$/.test(s.appearance?.customAccent ?? ''))) accentColor = accentHex({ accent, customAccent: s.appearance?.customAccent });
      } catch {
        /* never loaded yet */
      }
      out.push({
        id: manifest?.id ?? e.path,
        name: manifest?.name ?? path.basename(e.path),
        description: manifest?.description ?? '',
        createdAt: manifest?.createdAt ?? '',
        path: e.path,
        active: e.path === active,
        available,
        lastLoadedAt: e.lastLoadedAt,
        accent,
        accentColor,
      });
    }
    return out.sort((a, b) => Number(b.active) - Number(a.active) || (b.lastLoadedAt ?? '').localeCompare(a.lastLoadedAt ?? '') || a.name.localeCompare(b.name));
  }

  private async info(dir: string): Promise<ChipInfo> {
    const found = (await this.list()).find((c) => c.path === dir);
    if (!found) throw new FridayError('not_found', 'Chip not found in the library');
    return found;
  }

  private async targetFor(name: string, location?: string): Promise<string> {
    if (!location) return uniqueDir(path.join(this.d.defaultChipsDir, slugify(name)));
    if (await isEmptyOrMissing(location)) return location;
    return uniqueDir(path.join(location, slugify(name)));
  }

  private assertNotNested(target: string): void {
    for (const e of this.d.library.entries()) {
      if (isInside(target, e.path) || isInside(e.path, target)) throw new FridayError('validation', `A chip cannot be placed inside another chip (${e.path}).`);
    }
  }

  /** Create a chip from FRIDAY's default knowledge, personalised with its name. */
  async create(input: { name: string; description?: string; location?: string; copyUserProfile?: boolean; accent?: AppearanceSettings['accent'] }): Promise<ChipInfo> {
    const name = validateChipName(input.name);
    const dir = await this.targetFor(name, input.location);
    this.assertNotNested(dir);
    await writeChipManifest(dir, { id: newId(), name, description: (input.description ?? '').trim().slice(0, 500), createdAt: nowIso() });
    const store = new BrainStore(dataPaths(dir));
    await store.initialize(name);
    const settings = new SettingsService(dataPaths(dir));
    await settings.load();
    // Carry over how FRIDAY connects to Claude, so the new chip works immediately.
    const ai = this.current.settings.get().ai;
    await settings.update({ ai: { provider: ai.provider, claudeCodeModel: ai.claudeCodeModel, model: ai.model }, appearance: { accent: input.accent ?? 'violet' } });
    if (input.copyUserProfile !== false) {
      const profile = await this.current.store.readOptional('USER.md');
      if (profile) await store.write('USER.md', profile);
    }
    await this.d.library.add(dir);
    this.current.logger.info('system', 'chip.created', `Created memory chip "${name}"`, { path: dir });
    return this.info(dir);
  }

  /** Swap the running mind to another chip. On failure the previous chip is reopened. */
  async load(dir: string): Promise<ChipInfo> {
    if (dir === this.current.paths.root) return this.info(dir);
    if (this.swapping) throw new FridayError('conflict', 'A chip is already being loaded.');
    if (this.current.engine.activeRuns().length) throw new FridayError('conflict', 'Stop running tasks before loading another chip.');
    if (!(await looksLikeFridayData(dir)) && !(await exists(path.join(dir, CHIP_FILE)))) throw new FridayError('not_found', `No memory chip found at ${dir}.`);
    this.swapping = true;
    const previous = this.current.paths.root;
    try {
      await this.current.close();
      try {
        this.current = await this.d.createApp(dir);
      } catch (err) {
        this.current = await this.d.createApp(previous);
        throw new FridayError('storage', `Could not load the chip: ${(err as Error).message}. The previous chip was reloaded.`);
      }
      await this.d.library.setActive(dir);
      this.current.logger.info('system', 'chip.loaded', `Loaded memory chip "${this.current.chip.name}"`, { path: dir });
      this.d.onLoaded?.(this.current);
      return this.info(dir);
    } finally {
      this.swapping = false;
    }
  }

  /** Fork a chip: copy all of its memory into a new chip with a new identity and name. */
  async duplicate(sourceDir: string, newName: string): Promise<ChipInfo> {
    const name = validateChipName(newName);
    const source = await readChipManifest(sourceDir);
    const target = await this.targetFor(name);
    this.assertNotNested(target);
    if (sourceDir === this.current.paths.root) await this.current.copyDataTo(target);
    else await copyDataDir(sourceDir, target);
    await writeChipManifest(target, { id: newId(), name, description: source?.description ?? '', createdAt: nowIso() });
    await renameInBrain(new BrainStore(dataPaths(target)), source?.name ?? 'FRIDAY', name);
    await this.d.library.add(target);
    this.current.logger.info('system', 'chip.duplicated', `Duplicated "${source?.name ?? sourceDir}" as "${name}"`, { from: sourceDir, to: target });
    return this.info(target);
  }

  /** Rename the loaded chip; its personality files are updated to the new name. */
  async renameActive(newName: string, description?: string): Promise<ChipInfo> {
    const name = validateChipName(newName);
    const app = this.current;
    const old = app.chip;
    app.chip = await writeChipManifest(app.paths.root, { id: old.id, name, description: description !== undefined ? description.trim().slice(0, 500) : old.description, createdAt: old.createdAt });
    await renameInBrain(app.store, old.name, name);
    await app.memory.sync();
    app.logger.info('system', 'chip.renamed', `Renamed chip "${old.name}" to "${name}"`);
    return this.info(app.paths.root);
  }

  /** Register a folder that already holds FRIDAY data (e.g. a chip on an external disk). */
  async addExisting(dir: string): Promise<ChipInfo> {
    if (!(await looksLikeFridayData(dir))) throw new FridayError('validation', 'That folder does not contain FRIDAY memory (brain/MEMORY.md and database/).');
    let fallback = 'FRIDAY';
    try {
      fallback = validateChipName(path.basename(dir));
    } catch {
      /* keep FRIDAY */
    }
    await ensureChipManifest(dir, fallback);
    await this.d.library.add(dir);
    return this.info(dir);
  }

  /** Create a new chip from a backup archive (any FRIDAY backup works). */
  async importArchive(archive: string, nameOverride?: string): Promise<ChipInfo> {
    const res = await this.current.backups.extractAndValidate(archive);
    try {
      if (!res.valid || !res.dir || !res.manifest) throw new FridayError('validation', 'The archive failed validation.', { details: res.problems.join('\n') });
      const archived = await readChipManifest(res.dir);
      const name = validateChipName(nameOverride?.trim() || archived?.name || 'Imported');
      const target = await this.targetFor(name);
      this.assertNotNested(target);
      await fs.mkdir(target, { recursive: true });
      await fs.cp(path.join(res.dir, 'brain'), path.join(target, 'brain'), { recursive: true });
      if (await exists(path.join(res.dir, 'config'))) await fs.cp(path.join(res.dir, 'config'), path.join(target, 'config'), { recursive: true });
      if (await exists(path.join(res.dir, 'database', 'friday.sqlite'))) {
        await fs.mkdir(path.join(target, 'database'), { recursive: true });
        await fs.copyFile(path.join(res.dir, 'database', 'friday.sqlite'), path.join(target, 'database', 'friday.sqlite'));
      }
      const known = new Set((await this.list()).map((c) => c.id));
      const keepId = archived && !known.has(archived.id);
      await writeChipManifest(target, { id: keepId ? archived.id : newId(), name, description: archived?.description ?? '', createdAt: archived?.createdAt ?? nowIso() });
      await new BrainStore(dataPaths(target)).initialize(name);
      await this.d.library.add(target);
      this.current.logger.info('system', 'chip.imported', `Imported chip "${name}" from ${archive}`, { path: target });
      return this.info(target);
    } finally {
      if (res.dir) await fs.rm(res.dir, { recursive: true, force: true });
    }
  }

  /** Forget a chip (its folder is never deleted). The loaded chip cannot be removed. */
  async remove(dir: string): Promise<void> {
    if (dir === this.current.paths.root) throw new FridayError('conflict', 'Load another chip before removing this one from the list.');
    await this.d.library.remove(dir);
    this.current.logger.info('system', 'chip.removed', `Removed chip at ${dir} from the library (files kept)`);
  }

  /** Keep the library in sync when the loaded chip's folder is moved. */
  async replaceActivePath(newDir: string): Promise<void> {
    const old = this.current.paths.root;
    await this.d.library.remove(old);
    await this.d.library.setActive(newDir);
  }
}
