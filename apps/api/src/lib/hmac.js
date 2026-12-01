import crypto from 'node:crypto';

export function sign(rawBody, secret) {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

// Constant-time comparison; missing / malformed / wrong-length signatures are simply `false`.
export function verifySignature(rawBody, signature, secret) {
  if (!rawBody || typeof signature !== 'string' || !secret) return false;
  const expected = Buffer.from(sign(rawBody, secret), 'hex');
  const given = Buffer.from(signature, 'hex');
  if (given.length !== expected.length) return false; // non-hex input decodes shorter
  return crypto.timingSafeEqual(given, expected);
}
