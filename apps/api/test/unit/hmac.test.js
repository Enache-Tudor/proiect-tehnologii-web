import { describe, it, expect } from 'vitest';
import { sign, verifySignature } from '../../src/lib/hmac.js';

describe('hmac', () => {
  const body = '{"eventId":"evt-1","type":"CONFIRMED"}';

  it('U-HM-01: a valid signature passes (string and Buffer bodies)', () => {
    const sig = sign(body, 's3cret');
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifySignature(body, sig, 's3cret')).toBe(true);
    expect(verifySignature(Buffer.from(body), sig, 's3cret')).toBe(true);
  });

  it('U-HM-01: tampered body / signature, wrong secret, wrong length, non-hex, missing -> false', () => {
    const sig = sign(body, 's3cret');
    expect(verifySignature(`${body} `, sig, 's3cret')).toBe(false);
    expect(
      verifySignature(body, `${sig.slice(0, -1)}${sig.endsWith('0') ? '1' : '0'}`, 's3cret'),
    ).toBe(false);
    expect(verifySignature(body, sig, 'other')).toBe(false);
    expect(verifySignature(body, sig.slice(0, 32), 's3cret')).toBe(false);
    expect(verifySignature(body, `${sig}00`, 's3cret')).toBe(false);
    expect(verifySignature(body, 'z'.repeat(64), 's3cret')).toBe(false);
    expect(verifySignature(body, '', 's3cret')).toBe(false);
    expect(verifySignature(body, undefined, 's3cret')).toBe(false);
    expect(verifySignature(body, 42, 's3cret')).toBe(false);
    expect(verifySignature(undefined, sig, 's3cret')).toBe(false);
    expect(verifySignature(body, sig, '')).toBe(false);
  });
});
