import { AppError } from '../lib/errors.js';

// Fixed-window, in-memory limiter (resets on restart; one API instance only — see limitations).
// `now` and `key` are injectable for tests.
export function createRateLimiter({ windowMs, max, now = Date.now, key = (req) => req.ip }) {
  const hits = new Map(); // key -> { count, resetAt }

  return function rateLimit(req, res, next) {
    const t = now();
    if (hits.size > 1000) {
      for (const [k, entry] of hits) if (entry.resetAt <= t) hits.delete(k); // keep memory bounded
    }
    const k = key(req);
    let entry = hits.get(k);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + windowMs };
      hits.set(k, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - t) / 1000))));
      return next(new AppError(429, 'RATE_LIMITED', 'Too many attempts, try again later'));
    }
    next();
  };
}
