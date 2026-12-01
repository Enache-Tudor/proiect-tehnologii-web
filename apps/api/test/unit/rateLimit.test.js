import { describe, it, expect } from 'vitest';
import { createRateLimiter } from '../../src/middleware/rateLimit.js';

function run(limiter, req = { ip: '1.1.1.1' }) {
  const headers = {};
  let error = null;
  limiter(req, { set: (k, v) => (headers[k] = v) }, (err) => (error = err ?? null));
  return { headers, error };
}

describe('createRateLimiter', () => {
  it('allows `max` hits per window, then answers 429 RATE_LIMITED with Retry-After', () => {
    let t = 1_000_000;
    const limiter = createRateLimiter({ windowMs: 60_000, max: 3, now: () => t });
    for (let i = 0; i < 3; i++) expect(run(limiter).error).toBeNull();
    t += 20_000;
    const blocked = run(limiter);
    expect(blocked.error).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    expect(blocked.headers['Retry-After']).toBe('40'); // 60s window, 20s elapsed
  });

  it('the window resets', () => {
    let t = 0;
    const limiter = createRateLimiter({ windowMs: 1000, max: 1, now: () => t });
    expect(run(limiter).error).toBeNull();
    expect(run(limiter).error).not.toBeNull();
    t = 1000;
    expect(run(limiter).error).toBeNull();
  });

  it('counts each client separately', () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 1, now: () => 0 });
    expect(run(limiter, { ip: 'a' }).error).toBeNull();
    expect(run(limiter, { ip: 'a' }).error).not.toBeNull();
    expect(run(limiter, { ip: 'b' }).error).toBeNull();
  });

  it('forgets expired clients so memory stays bounded', () => {
    let t = 0;
    const limiter = createRateLimiter({ windowMs: 10, max: 1, now: () => t });
    for (let i = 0; i < 1500; i++) run(limiter, { ip: `ip-${i}` });
    t = 100; // everything above is expired
    expect(run(limiter, { ip: 'ip-0' }).error).toBeNull(); // triggers the sweep, fresh window
    expect(run(limiter, { ip: 'ip-0' }).error).not.toBeNull();
  });
});
