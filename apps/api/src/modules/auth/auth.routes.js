import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { SESSION_COOKIE, requireAuth } from '../../middleware/auth.js';
import { unauthenticated } from '../../lib/errors.js';
import { parseDurationMs } from '../../lib/duration.js';
import { createRateLimiter } from '../../middleware/rateLimit.js';
import { loginBody, registerBody } from './auth.schemas.js';
import { toPublicUser } from './auth.serializer.js';

export function createAuthRouter(ctx) {
  const router = Router();
  const auth = ctx.services.auth;

  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: ctx.config.isProd,
    path: '/',
  };
  const setSession = (res, user) =>
    res.cookie(SESSION_COOKIE, auth.issueToken(user), {
      ...cookieOptions,
      maxAge: parseDurationMs(ctx.config.jwt.ttl),
    });

  // The token is only ever delivered via the cookie, never in a response body.
  router.post('/register', validate({ body: registerBody }), async (req, res) => {
    const user = await auth.register(req.valid.body);
    setSession(res, user);
    res.status(201).json({ user: toPublicUser(user) });
  });

  // 10 attempts / minute / IP by default (LOGIN_RATE_LIMIT_*), counted before validation
  const loginLimiter = createRateLimiter(ctx.config.loginRateLimit);

  router.post('/login', loginLimiter, validate({ body: loginBody }), async (req, res) => {
    const user = await auth.login(req.valid.body);
    setSession(res, user);
    res.json({ user: toPublicUser(user) });
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.status(204).end();
  });

  router.get('/me', requireAuth, async (req, res) => {
    const user = await auth.getById(req.user.id);
    if (!user) throw unauthenticated(); // account deleted after the token was issued
    res.json({ user: toPublicUser(user) });
  });

  return router;
}
