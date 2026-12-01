import { describe, it, expect } from 'vitest';
import { computeBackoffMs, parseRetryAfter } from '../../src/lib/backoff.js';

const opts = { baseDelayMs: 500, maxDelayMs: 8000 };

describe('computeBackoffMs', () => {
  it('U-BO-01: grows exponentially, is capped, and jitter stays within [50%, 100%]', () => {
    const low = (a) => computeBackoffMs(a, { ...opts, random: () => 0 });
    const high = (a) => computeBackoffMs(a, { ...opts, random: () => 1 });
    // exp: 500, 1000, 2000, 4000, 8000, 8000 (cap)
    expect([1, 2, 3, 4, 5, 6].map(high)).toEqual([500, 1000, 2000, 4000, 8000, 8000]);
    expect([1, 2, 3, 4, 5, 6].map(low)).toEqual([250, 500, 1000, 2000, 4000, 4000]);
    for (let attempt = 1; attempt <= 8; attempt++) {
      const exp = Math.min(8000, 500 * 2 ** (attempt - 1));
      for (let i = 0; i < 50; i++) {
        const d = computeBackoffMs(attempt, opts);
        expect(d).toBeGreaterThanOrEqual(exp / 2);
        expect(d).toBeLessThanOrEqual(exp);
      }
    }
  });

  it('U-BO-02: a longer Retry-After wins but never exceeds maxDelayMs; a shorter one is ignored', () => {
    const r = (retryAfterMs) => computeBackoffMs(1, { ...opts, retryAfterMs, random: () => 1 });
    expect(r(undefined)).toBe(500);
    expect(r(null)).toBe(500);
    expect(r(200)).toBe(500);
    expect(r(2000)).toBe(2000);
    expect(r(60_000)).toBe(8000);
  });
});

describe('parseRetryAfter', () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  it('U-BO-02: seconds, HTTP dates and invalid values', () => {
    expect(parseRetryAfter('120', now)).toBe(120_000);
    expect(parseRetryAfter('0', now)).toBe(0);
    expect(parseRetryAfter(' 2 ', now)).toBe(2000);
    expect(parseRetryAfter('1.5', now)).toBe(1500);
    expect(parseRetryAfter('Tue, 01 Dec 2026 10:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfter('Tue, 01 Dec 2026 09:00:00 GMT', now)).toBe(0); // in the past
    for (const bad of ['abc', '', '   ', '-5', null, undefined]) {
      expect(parseRetryAfter(bad, now), String(bad)).toBeNull();
    }
  });
});
