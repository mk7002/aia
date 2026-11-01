import { promises as fs } from 'node:fs';
import path from 'node:path';
import { atomicWrite, nowIso } from '../core/util';

interface LibraryFile {
  version: 1;
  active: string | null;
  chips: Array<{ path: string; lastLoadedAt: string | null }>;
}

/**
 * The list of chips FRIDAY knows about and which one is loaded. Stored in Electron's
 * userData (outside every chip), so it survives switching chips and never travels with a chip.
 */
export class ChipLibrary {
  private data: LibraryFile = { version: 1, active: null, chips: [] };

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8')) as Partial<LibraryFile>;
      this.data = { version: 1, active: raw.active ?? null, chips: Array.isArray(raw.chips) ? raw.chips.filter((c) => typeof c?.path === 'string') : [] };
    } catch {
      this.data = { version: 1, active: null, chips: [] };
    }
  }

  private async save(): Promise<void> {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await atomicWrite(this.file, JSON.stringify(this.data, null, 2));
  }

  get active(): string | null {
    return this.data.active;
  }

  entries(): Array<{ path: string; lastLoadedAt: string | null }> {
    return [...this.data.chips];
  }

  async add(dir: string): Promise<void> {
    if (!this.data.chips.some((c) => c.path === dir)) this.data.chips.push({ path: dir, lastLoadedAt: null });
    await this.save();
  }

  async setActive(dir: string): Promise<void> {
    if (!this.data.chips.some((c) => c.path === dir)) this.data.chips.push({ path: dir, lastLoadedAt: null });
    this.data.active = dir;
    this.data.chips = this.data.chips.map((c) => (c.path === dir ? { ...c, lastLoadedAt: nowIso() } : c));
    await this.save();
  }

  async remove(dir: string): Promise<void> {
    this.data.chips = this.data.chips.filter((c) => c.path !== dir);
    await this.save();
  }
}
