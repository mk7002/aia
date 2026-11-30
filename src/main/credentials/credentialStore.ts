import { promises as fs } from 'node:fs';
import path from 'node:path';
import { FridayError } from '../core/errors';
import { registerSecret, unregisterSecret } from '../core/redact';
import { atomicWrite } from '../core/util';

export type CredentialName = 'anthropic_api_key' | 'slack_user_token' | 'google_oauth' | 'google_client_secret' | 'workday_data_key' | 'tts_api_key';

export interface CredentialStore {
  readonly kind: 'keychain' | 'memory';
  isSecure(): boolean;
  get(name: CredentialName): Promise<string | null>;
  set(name: CredentialName, value: string): Promise<void>;
  delete(name: CredentialName): Promise<void>;
}

/** Subset of Electron's safeStorage used here (injected so the store is testable). */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * Credentials encrypted with Electron safeStorage. On macOS the encryption key is
 * held in the login Keychain ("FRIDAY Safe Storage"), so the ciphertext file is useless
 * without the user's Keychain. The file lives in Electron's userData directory —
 * outside the portable ~/FRIDAY data directory — so it is never included in backups.
 */
export class SafeStorageCredentialStore implements CredentialStore {
  readonly kind = 'keychain' as const;
  private cache = new Map<CredentialName, string | null>();

  constructor(
    private readonly file: string,
    private readonly safeStorage: SafeStorageLike,
  ) {}

  isSecure(): boolean {
    return this.safeStorage.isEncryptionAvailable();
  }

  private async readAll(): Promise<Record<string, string>> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8')) as Record<string, string>;
      return raw && typeof raw === 'object' ? raw : {};
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
      return {};
    }
  }

  async get(name: CredentialName): Promise<string | null> {
    if (this.cache.has(name)) return this.cache.get(name) ?? null;
    if (!this.isSecure()) return null;
    const all = await this.readAll();
    const enc = all[name];
    let value: string | null = null;
    if (enc) {
      try {
        value = this.safeStorage.decryptString(Buffer.from(enc, 'base64'));
      } catch {
        value = null;
      }
    }
    registerSecret(value);
    this.cache.set(name, value);
    return value;
  }

  async set(name: CredentialName, value: string): Promise<void> {
    if (!this.isSecure()) {
      throw new FridayError('credentials', 'Secure credential storage (macOS Keychain) is unavailable.', {
        suggestedAction: 'Set the ANTHROPIC_API_KEY environment variable before launching FRIDAY instead.',
      });
    }
    const all = await this.readAll();
    all[name] = this.safeStorage.encryptString(value).toString('base64');
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await atomicWrite(this.file, JSON.stringify(all));
    await fs.chmod(this.file, 0o600);
    unregisterSecret(this.cache.get(name));
    registerSecret(value);
    this.cache.set(name, value);
  }

  async delete(name: CredentialName): Promise<void> {
    const all = await this.readAll();
    delete all[name];
    await atomicWrite(this.file, JSON.stringify(all));
    unregisterSecret(this.cache.get(name));
    this.cache.set(name, null);
  }
}

/** In-memory store for tests. */
export class MemoryCredentialStore implements CredentialStore {
  readonly kind = 'memory' as const;
  private values = new Map<CredentialName, string>();
  isSecure(): boolean {
    return true;
  }
  async get(name: CredentialName): Promise<string | null> {
    return this.values.get(name) ?? null;
  }
  async set(name: CredentialName, value: string): Promise<void> {
    registerSecret(value);
    this.values.set(name, value);
  }
  async delete(name: CredentialName): Promise<void> {
    this.values.delete(name);
  }
}

/** Basic shape check so obviously wrong input is rejected before it is stored. */
export function validateAnthropicKeyFormat(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) throw new FridayError('validation', 'API key is empty');
  if (/\s/.test(trimmed)) throw new FridayError('validation', 'API key must not contain whitespace');
  if (trimmed.length < 20 || trimmed.length > 300) throw new FridayError('validation', 'API key length looks wrong');
  return trimmed;
}
