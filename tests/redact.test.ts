import { describe, expect, it } from 'vitest';
import { redact, redactValue, registerSecret } from '../src/main/core/redact';
import { BoundedBuffer } from '../src/main/core/util';

describe('secret redaction', () => {
  it('redacts common credential formats', () => {
    // Fake credentials are assembled at runtime so secret scanners never see realistic literals in the source.
    const join = (...parts: string[]) => parts.join('');
    const text = [
      join('key sk-ant-', 'api03-', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'),
      join('Authorization: Bearer ', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', '.payload'),
      join('gh', 'p_', 'abcdefghijklmnopqrstuvwxyz0123456789'),
      join('AK', 'IA', 'ABCDEFGHIJKLMNOP'),
      'password=hunter2hunter2',
      join('-----BEGIN RSA ', 'PRIVATE KEY-----\nMIIabc\n-----END RSA ', 'PRIVATE KEY-----'),
    ].join('\n');
    const out = redact(text);
    expect(out).not.toMatch(/sk-ant-api03/);
    expect(out).not.toMatch(/eyJhbGci/);
    expect(out).not.toMatch(/ghp_abc/);
    expect(out).not.toMatch(/AKIAABCD/);
    expect(out).not.toMatch(/hunter2/);
    expect(out).not.toMatch(/MIIabc/);
  });

  it('redacts registered exact secrets anywhere', () => {
    registerSecret('custom-secret-value-123');
    expect(redact('url?token=custom-secret-value-123&x=1')).toBe('url?token=[REDACTED_SECRET]&x=1');
  });

  it('deep-redacts objects including sensitive keys', () => {
    const out = redactValue({ apiKey: 'abc', nested: { msg: 'sk-ant-xxxxxxxxxxxxxxxx' }, list: ['Bearer abcdefghijklmnopqrstu'] });
    expect(out).toEqual({ apiKey: '[REDACTED]', nested: { msg: '[REDACTED_ANTHROPIC_KEY]' }, list: ['Bearer [REDACTED_TOKEN]'] });
  });

  it('leaves ordinary text untouched', () => {
    const s = 'Run ./gradlew assembleDebug in android/ and check build/outputs.';
    expect(redact(s)).toBe(s);
  });
});

describe('BoundedBuffer', () => {
  it('keeps head and tail of large output', () => {
    const b = new BoundedBuffer(100);
    for (let i = 0; i < 100; i++) b.append(`line-${i}\n`);
    const s = b.toString();
    expect(b.truncated).toBe(true);
    expect(s).toContain('line-0');
    expect(s).toContain('line-99');
    expect(s).toMatch(/characters omitted/);
    expect(s.length).toBeLessThan(200);
  });
});
