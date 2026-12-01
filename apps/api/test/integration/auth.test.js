import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createTestApp } from '../helpers/testApp.js';
import { createUser, TEST_PASSWORD } from '../helpers/fixtures.js';
import { loginAs } from '../helpers/auth.js';
import { authenticate, requireAuth, requireRole } from '../../src/middleware/auth.js';
import { createErrorHandler } from '../../src/middleware/errorHandler.js';

const API = '/api/v1';
const valid = {
  email: 'ana@example.com',
  password: 'Secret123',
  name: 'Ana',
  role: 'CUSTOMER',
};

const sessionCookie = (res) =>
  (res.headers['set-cookie'] ?? []).find((c) => c.startsWith('mp_session='));

describe('auth', () => {
  let t;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('I-AU-01: register -> login -> me; HttpOnly cookie; no hash or token in any body', async () => {
    const agent = request.agent(t.app);
    const reg = await agent.post(`${API}/auth/register`).send(valid);
    expect(reg.status).toBe(201);
    expect(reg.body.user).toMatchObject({
      email: 'ana@example.com',
      role: 'CUSTOMER',
      shopName: null,
    });
    const cookie = sessionCookie(reg);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//);

    const token = cookie.split(';')[0].split('=')[1];
    const bodies = [reg.text];

    const me = await agent.get(`${API}/auth/me`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('ana@example.com');
    bodies.push(me.text);

    const plain = await request(t.app)
      .post(`${API}/auth/login`)
      .send({ email: valid.email, password: valid.password });
    expect(plain.status).toBe(200);
    expect(sessionCookie(plain)).toBeTruthy();
    bodies.push(plain.text);

    for (const text of bodies) {
      expect(text).not.toMatch(/passwordHash|password_hash|\$2[aby]\$/);
      expect(text).not.toContain(token);
    }
    // stored lowercase, hash is bcrypt
    const row = await t.models.User.findOne({ where: { email: 'ana@example.com' } });
    expect(row.passwordHash).toMatch(/^\$2[aby]\$10\$/);
  });

  it('normalizes email case on register and login', async () => {
    const res = await request(t.app)
      .post(`${API}/auth/register`)
      .send({ ...valid, email: '  Bob@Example.COM ' });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe('bob@example.com');
    const login = await request(t.app)
      .post(`${API}/auth/login`)
      .send({ email: 'BOB@example.com', password: valid.password });
    expect(login.status).toBe(200);
  });

  it('registers a seller with shopName; seller needs shopName', async () => {
    const ok = await request(t.app)
      .post(`${API}/auth/register`)
      .send({ ...valid, email: 'shop@example.com', role: 'SELLER', shopName: 'Lumina SRL' });
    expect(ok.status).toBe(201);
    expect(ok.body.user).toMatchObject({ role: 'SELLER', shopName: 'Lumina SRL' });

    const bad = await request(t.app)
      .post(`${API}/auth/register`)
      .send({ ...valid, email: 'shop2@example.com', role: 'SELLER' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.map((d) => d.path)).toContain('body.shopName');
  });

  it('I-AU-02: wrong password and unknown email give the identical 401', async () => {
    const wrong = await request(t.app)
      .post(`${API}/auth/login`)
      .send({ email: valid.email, password: 'Wrong1234' });
    const unknown = await request(t.app)
      .post(`${API}/auth/login`)
      .send({ email: 'nobody@example.com', password: 'Wrong1234' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(sessionCookie(wrong)).toBeUndefined();
  });

  it('I-AU-03: duplicate email -> 409 EMAIL_TAKEN (any case); role ADMIN -> 400', async () => {
    const dup = await request(t.app)
      .post(`${API}/auth/register`)
      .send({ ...valid, email: 'ANA@example.com' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('EMAIL_TAKEN');

    const admin = await request(t.app)
      .post(`${API}/auth/register`)
      .send({ ...valid, email: 'evil@example.com', role: 'ADMIN' });
    expect(admin.status).toBe(400);
    expect(admin.body.error.code).toBe('VALIDATION_ERROR');
    expect(await t.models.User.count({ where: { email: 'evil@example.com' } })).toBe(0);
  });

  it('I-AU-04: invalid input -> 400 with details', async () => {
    const cases = [
      [{ ...valid, email: 'not-an-email' }, 'body.email'],
      [{ ...valid, password: 'short1' }, 'body.password'],
      [{ ...valid, password: 'onlyletters' }, 'body.password'],
      [{ ...valid, password: '12345678' }, 'body.password'],
      [{ ...valid, password: 'a1'.repeat(40) }, 'body.password'], // 80 bytes > 72
      [{ ...valid, isAdmin: true }, 'body'], // unknown field (strict)
      [{ ...valid, name: '' }, 'body.name'],
    ];
    for (const [payload, path] of cases) {
      const res = await request(t.app).post(`${API}/auth/register`).send(payload);
      expect(res.status, JSON.stringify(payload)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
      expect(res.body.error.details.map((d) => d.path)).toContain(path);
    }
    const login = await request(t.app).post(`${API}/auth/login`).send({ email: 'x' });
    expect(login.status).toBe(400);
  });

  it('two registrations racing for one email: the loser gets 409 EMAIL_TAKEN from the UNIQUE index', async () => {
    // simulate "the pre-check saw nothing" so that the INSERT is what collides
    const spy = vi.spyOn(t.models.User, 'findOne').mockResolvedValueOnce(null);
    try {
      const res = await request(t.app).post(`${API}/auth/register`).send(valid);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('EMAIL_TAKEN');
    } finally {
      spy.mockRestore();
    }
  });

  it('logout clears the cookie; me without session -> 401', async () => {
    const agent = request.agent(t.app);
    await agent.post(`${API}/auth/login`).send({ email: valid.email, password: valid.password });
    const out = await agent.post(`${API}/auth/logout`);
    expect(out.status).toBe(204);
    expect(sessionCookie(out)).toMatch(/Expires=Thu, 01 Jan 1970/);
    const me = await agent.get(`${API}/auth/me`);
    expect(me.status).toBe(401);
    expect(me.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('accepts Authorization: Bearer; bad / forged / expired tokens are just anonymous', async () => {
    const user = await t.models.User.findOne({ where: { email: valid.email } });
    const good = t.ctx.services.auth.issueToken(user);
    const ok = await request(t.app).get(`${API}/auth/me`).set('Authorization', `Bearer ${good}`);
    expect(ok.status).toBe(200);

    const forged = jwt.sign({ role: 'ADMIN' }, 'other-secret', { subject: String(user.id) });
    const expired = jwt.sign({ role: 'CUSTOMER' }, 'test-secret', {
      subject: String(user.id),
      expiresIn: -10,
    });
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(`{"sub":"${user.id}","role":"ADMIN"}`).toString('base64url')}.`;
    for (const token of [forged, expired, none, 'garbage']) {
      const res = await request(t.app)
        .get(`${API}/auth/me`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(401);
    }
  });

  it('me -> 401 when the account no longer exists', async () => {
    const u = await createUser(t.models, 'CUSTOMER');
    const token = t.ctx.services.auth.issueToken(u);
    await t.models.User.destroy({ where: { id: u.id } });
    const res = await request(t.app).get(`${API}/auth/me`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('JWT carries role + subject only, HS256', async () => {
    const user = await t.models.User.findOne({ where: { email: valid.email } });
    const decoded = jwt.decode(t.ctx.services.auth.issueToken(user), { complete: true });
    expect(decoded.header.alg).toBe('HS256');
    expect(decoded.payload.sub).toBe(String(user.id));
    expect(Object.keys(decoded.payload).sort()).toEqual(['exp', 'iat', 'role', 'sub']);
  });

  it('loginAs helper returns a logged-in agent', async () => {
    const user = await createUser(t.models, 'CUSTOMER');
    const agent = await loginAs(t.app, user);
    expect((await agent.get(`${API}/auth/me`)).body.user.id).toBe(user.id);
    expect(TEST_PASSWORD).toBeTruthy();
  });
});

describe('session cookie in production', () => {
  it('is Secure only when running in production', async () => {
    const body = { email: 'p@example.com', password: 'Secret123', name: 'P', role: 'CUSTOMER' };
    const prod = await createTestApp({ configOverrides: { isProd: true } });
    const dev = await createTestApp();
    try {
      const a = await request(prod.app).post(`${API}/auth/register`).send(body);
      expect(sessionCookie(a)).toMatch(/; Secure/);
      expect(sessionCookie(a)).toMatch(/HttpOnly/);
      const b = await request(dev.app).post(`${API}/auth/register`).send(body);
      expect(sessionCookie(b)).not.toMatch(/Secure/);
    } finally {
      await prod.close();
      await dev.close();
    }
  });
});

describe('permissions middleware', () => {
  let t;
  let app;
  beforeAll(async () => {
    t = await createTestApp();
    // Same middleware the real modules will use, on probe routes (real routes arrive in later phases).
    app = express();
    app.use(express.json());
    app.use(authenticate(t.ctx.services.auth));
    app.get('/protected', requireAuth, (req, res) => res.json(req.user));
    app.get('/seller/x', requireRole('SELLER'), (_req, res) => res.json({ ok: true }));
    app.get('/admin/x', requireRole('ADMIN'), (_req, res) => res.json({ ok: true }));
    app.get('/cart', requireRole('CUSTOMER'), (_req, res) => res.json({ ok: true }));
    app.use(createErrorHandler({ logger: t.ctx.logger }));
  });
  afterAll(() => t.close());

  const bearer = async (role) => {
    const u = await createUser(t.models, role);
    return `Bearer ${t.ctx.services.auth.issueToken(u)}`;
  };

  it('I-PE-01: anonymous -> 401; wrong role -> 403; right role -> 200', async () => {
    for (const path of ['/protected', '/seller/x', '/admin/x', '/cart']) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
    }
    const customer = await bearer('CUSTOMER');
    const seller = await bearer('SELLER');
    const admin = await bearer('ADMIN');

    for (const path of ['/seller/x', '/admin/x']) {
      const res = await request(app).get(path).set('Authorization', customer);
      expect(res.status, path).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
    expect((await request(app).get('/cart').set('Authorization', seller)).status).toBe(403);
    expect((await request(app).get('/admin/x').set('Authorization', seller)).status).toBe(403);

    expect((await request(app).get('/cart').set('Authorization', customer)).status).toBe(200);
    expect((await request(app).get('/seller/x').set('Authorization', seller)).status).toBe(200);
    expect((await request(app).get('/admin/x').set('Authorization', admin)).status).toBe(200);
  });

  it('sets req.user = { id, role } from the token', async () => {
    const u = await createUser(t.models, 'SELLER');
    const res = await request(app)
      .get('/protected')
      .set('Authorization', `Bearer ${t.ctx.services.auth.issueToken(u)}`);
    expect(res.body).toEqual({ id: u.id, role: 'SELLER' });
  });
});
