import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ChipIdentity } from '@shared/types';
import { FridayError } from '../core/errors';
import { atomicWrite, newId, nowIso } from '../core/util';

/** Identity card stored at the root of every chip (data folder). */
export const CHIP_FILE = 'chip.json';

const ChipManifestSchema = z.object({
  format: z.literal('friday-chip'),
  version: z.literal(1),
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(40),
  description: z.string().max(500).default(''),
  createdAt: z.string(),
});

export type ChipManifest = z.infer<typeof ChipManifestSchema>;

/** Chip names become the assistant's name ("You are JARVIS"): short, printable, no path characters. */
export function validateChipName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u.test(name)) {
    throw new FridayError('validation', 'Chip names must be 1–40 letters, digits, spaces, dots, dashes or underscores, starting with a letter or digit.');
  }
  return name;
}

export async function readChipManifest(dir: string): Promise<ChipManifest | null> {
  try {
    const parsed = ChipManifestSchema.safeParse(JSON.parse(await fs.readFile(path.join(dir, CHIP_FILE), 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function writeChipManifest(dir: string, identity: Omit<ChipManifest, 'format' | 'version'>): Promise<ChipManifest> {
  const manifest: ChipManifest = { format: 'friday-chip', version: 1, ...identity };
  await fs.mkdir(dir, { recursive: true });
  await atomicWrite(path.join(dir, CHIP_FILE), JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

/**
 * Read the chip's identity, creating one if the folder predates chips (an existing ~/FRIDAY
 * becomes the "FRIDAY" chip). Only chip.json is added; nothing else is touched.
 */
export async function ensureChipManifest(dir: string, defaultName = 'FRIDAY'): Promise<ChipManifest> {
  const existing = await readChipManifest(dir);
  if (existing) return existing;
  return writeChipManifest(dir, { id: newId(), name: defaultName, description: '', createdAt: nowIso() });
}

export const toIdentity = (m: ChipManifest): ChipIdentity => ({ id: m.id, name: m.name, description: m.description, createdAt: m.createdAt });
