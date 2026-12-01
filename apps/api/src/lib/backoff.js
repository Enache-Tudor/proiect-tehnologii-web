// Equal jitter: delay in [exp/2, exp], exp = min(max, base * 2^(attempt-1)).
// A server-provided Retry-After wins when it is longer, but never beyond maxDelayMs.
export function computeBackoffMs(
  attempt,
  { baseDelayMs, maxDelayMs, retryAfterMs, random = Math.random },
) {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
  const delay = exp / 2 + random() * (exp / 2);
  if (retryAfterMs != null && retryAfterMs > delay) return Math.min(retryAfterMs, maxDelayMs);
  return delay;
}

// "120" (seconds) or an HTTP date -> milliseconds from `now`; anything else -> null.
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null) return null;
  const text = String(value).trim();
  if (text === '') return null;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  // An HTTP date always has a day/month name; this keeps Date.parse from reading '-5' as a year.
  if (!/[A-Za-z]/.test(text)) return null;
  const at = Date.parse(text);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - now);
}
