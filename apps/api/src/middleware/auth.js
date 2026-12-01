import { forbidden, unauthenticated } from '../lib/errors.js';

export const SESSION_COOKIE = 'mp_session';

function extractToken(req) {
  const cookie = req.cookies?.[SESSION_COOKIE];
  if (cookie) return cookie;
  const header = req.get('authorization');
  if (header?.startsWith('Bearer ')) return header.slice(7).trim();
  return null;
}

// Global: sets req.user from the session cookie / Bearer token. Invalid token => anonymous.
export function authenticate(authService) {
  return (req, _res, next) => {
    const token = extractToken(req);
    req.user = token ? authService.verifyToken(token) : null;
    next();
  };
}

export function requireAuth(req, _res, next) {
  if (!req.user) return next(unauthenticated());
  next();
}

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(unauthenticated());
    if (!roles.includes(req.user.role)) return next(forbidden());
    next();
  };
}
