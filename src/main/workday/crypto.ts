import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { CredentialStore } from '../credentials/credentialStore';
import { FridayError } from '../core/errors';

/**
 * Encrypts Slack message bodies and meeting transcripts at rest (AES-256-GCM). The key lives in
 * FRIDAY's credential store (Keychain-protected, outside the data folder and its backups), so a
 * copied database or backup alone does not reveal the content.
 */
export class WorkCrypto {
  private key: Buffer | null = null;

  constructor(private readonly credentials: CredentialStore) {}

  private async getKey(): Promise<Buffer> {
    if (this.key) return this.key;
    let b64 = await this.credentials.get('workday_data_key');
    if (!b64) {
      if (!this.credentials.isSecure()) throw new FridayError('credentials', 'Secure storage (macOS Keychain) is unavailable, so work data can’t be stored encrypted.');
      b64 = randomBytes(32).toString('base64');
      await this.credentials.set('workday_data_key', b64);
    }
    this.key = Buffer.from(b64, 'base64');
    return this.key;
  }

  async encrypt(text: string): Promise<string> {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', await this.getKey(), iv);
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${body.toString('base64')}`;
  }

  async decrypt(blob: string): Promise<string> {
    const [v, iv, tag, body] = blob.split(':');
    if (v !== 'v1' || !iv || !tag || body === undefined) throw new FridayError('storage', 'Unreadable encrypted work data');
    const d = createDecipheriv('aes-256-gcm', await this.getKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]).toString('utf8');
  }

  /** Forget the key (after "Delete all work data"). */
  async destroy(): Promise<void> {
    this.key = null;
    await this.credentials.delete('workday_data_key');
  }
}
