import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp } from '../helpers/testApp.js';
import { createUser, TEST_PASSWORD } from '../helpers/fixtures.js';

const API = '/api/v1';

describe('login rate limit', () => {
  let t;
  let user;
  beforeAll(async () => {
    t = await createTestApp({ configOverrides: { loginRateLimit: { max: 3, windowMs: 60_000 } } });
    user = await createUser(t.models, 'CUSTOMER');
  });
  afterAll(() => t.close());

  it('blocks the 4th login attempt within the window (even with the right password)', async () => {
    const login = (password) =>
      request(t.app).post(`${API}/auth/login`).send({ email: user.email, password });
    expect((await login('Wrong1234')).status).toBe(401);
    expect((await login('Wrong1234')).status).toBe(401);
    expect((await login(TEST_PASSWORD)).status).toBe(200);
    const blocked = await login(TEST_PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.headers['set-cookie']).toBeUndefined();
  });

  it('only /auth/login is limited', async () => {
    for (let i = 0; i < 6; i++) {
      const res = await request(t.app)
        .post(`${API}/auth/register`)
        .send({ email: `new${i}@example.com`, password: 'Secret123', name: 'N', role: 'CUSTOMER' });
      expect(res.status).toBe(201);
    }
    expect((await request(t.app).get(`${API}/health`)).status).toBe(200);
  });
});

describe('security headers (helmet)', () => {
  it('sets hardening headers on API responses and hides x-powered-by', async () => {
    const t = await createTestApp();
    try {
      const res = await request(t.app).get(`${API}/health`);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBeDefined();
      expect(res.headers['content-security-policy']).toContain("default-src 'self'");
      expect(res.headers['strict-transport-security']).toBeDefined();
      expect(res.headers['x-powered-by']).toBeUndefined();
      // errors carry them too
      expect((await request(t.app).get(`${API}/nope`)).headers['x-content-type-options']).toBe(
        'nosniff',
      );
    } finally {
      await t.close();
    }
  });
});

describe('serving the SPA (STATIC_DIR)', () => {
  let t;
  let dir;
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-spa-'));
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><title>SPA</title><div id="root"></div>',
    );
    fs.writeFileSync(path.join(dir, 'assets', 'app-abc123.js'), 'console.log("app")');
    fs.writeFileSync(path.join(dir, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.writeFileSync(path.join(dir, '.secret'), 'nope');
    t = await createTestApp({ configOverrides: { staticDir: dir } });
  });
  afterAll(async () => {
    await t.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('serves index.html at / and for client-side routes (refresh on /orders/5)', async () => {
    for (const url of ['/', '/orders/5', '/seller/products/12/edit']) {
      const res = await request(t.app).get(url);
      expect(res.status, url).toBe(200);
      expect(res.text).toContain('<title>SPA</title>');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
  });

  it('serves real files; fingerprinted assets are cached forever, other files revalidate', async () => {
    const asset = await request(t.app).get('/assets/app-abc123.js');
    expect(asset.status).toBe(200);
    expect(asset.headers['content-type']).toMatch(/javascript/);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    const icon = await request(t.app).get('/favicon.svg');
    expect(icon.status).toBe(200);
    expect(icon.headers['cache-control']).toBe('no-cache');
  });

  it('the API is untouched: JSON 404 for unknown /api routes, real endpoints still work', async () => {
    const unknown = await request(t.app).get('/api/v1/nope');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
    expect((await request(t.app).get('/api/nope')).body.error.code).toBe('NOT_FOUND');
    expect((await request(t.app).get('/api/v1/health')).body.status).toBe('ok');
    expect((await request(t.app).get('/api')).status).toBe(404);
    expect((await request(t.app).get('/api')).body.error.code).toBe('NOT_FOUND');
  });

  it('does not leak files outside the directory or dotfiles', async () => {
    expect((await request(t.app).get('/.secret')).text).not.toContain('nope');
    const traversal = await request(t.app).get('/..%2f..%2fetc%2fpasswd');
    expect(traversal.text).not.toContain('root:');
    const raw = await request(t.app).get('/assets/../../../etc/passwd');
    expect(raw.text).not.toContain('root:');
  });

  it('only GET falls back to the SPA', async () => {
    expect((await request(t.app).post('/orders/5').send({})).status).toBe(404);
  });
});

describe('STATIC_DIR misconfigured', () => {
  it('without index.html the SPA is not mounted and the API still works', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-empty-'));
    const t = await createTestApp({ configOverrides: { staticDir: dir } });
    try {
      expect((await request(t.app).get('/')).status).toBe(404);
      expect((await request(t.app).get(`${API}/health`)).status).toBe(200);
    } finally {
      await t.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('server process', () => {
  it('starts, serves /health, and exits 0 on SIGTERM after stopping the dispatcher and closing the DB', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-proc-'));
    const child = spawn(process.execPath, ['src/server.js'], {
      cwd: path.resolve(import.meta.dirname, '../..'),
      env: {
        ...process.env,
        PORT: '0',
        DB_STORAGE: path.join(dir, 'p.sqlite'),
        DISPATCHER_ENABLED: 'true',
        DISPATCHER_INTERVAL_MS: '50',
        NODE_ENV: 'development',
      },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const exited = new Promise((resolve) =>
      child.on('exit', (code, signal) => resolve({ code, signal })),
    );
    try {
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`server did not start:\n${out}`)), 10_000);
        const poll = setInterval(() => {
          const m = out.match(/"msg":"api listening","port":(\d+)/);
          if (m) {
            clearInterval(poll);
            clearTimeout(timer);
            resolve(Number(m[1]));
          }
        }, 25);
      });
      const health = await fetch(`http://127.0.0.1:${port}/api/v1/health`).then((r) => r.json());
      expect(health).toEqual({ status: 'ok', db: 'ok', dispatcher: 'running' });

      child.kill('SIGTERM');
      const result = await Promise.race([
        exited,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error(`did not exit:\n${out}`)), 8000),
        ),
      ]);
      expect(result).toEqual({ code: 0, signal: null });
      expect(out).toContain('"msg":"shutting down","signal":"SIGTERM"');
      expect(out).not.toMatch(/"level":"error"/);
    } finally {
      child.kill('SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
