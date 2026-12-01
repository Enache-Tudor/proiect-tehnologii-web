import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { createTestApp } from '../helpers/testApp.js';
import { createErrorHandler } from '../../src/middleware/errorHandler.js';
import { validate } from '../../src/middleware/validate.js';
import { z } from 'zod';
import { createLogger } from '../../src/lib/logger.js';

describe('app foundation', () => {
  let t;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('GET /api/v1/health -> 200 ok', async () => {
    const res = await request(t.app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'ok', dispatcher: 'disabled' });
  });

  it('GET /health -> 503 degraded when the database does not answer', async () => {
    const spy = vi.spyOn(t.db, 'ping').mockRejectedValueOnce(new Error('disk gone'));
    try {
      const res = await request(t.app).get('/api/v1/health');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ status: 'degraded', db: 'error', dispatcher: 'disabled' });
    } finally {
      spy.mockRestore();
    }
  });

  it('a body over the 100 kb limit -> 400 VALIDATION_ERROR (not a 500)', async () => {
    const res = await request(t.app)
      .post('/api/v1/auth/login')
      .send({ email: 'a@example.com', password: 'x'.repeat(150_000) });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Request body too large',
    });
  });

  it('unknown /api route -> 404 NOT_FOUND in the uniform error format', async () => {
    const res = await request(t.app).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('malformed JSON -> 400 VALIDATION_ERROR', async () => {
    const res = await request(t.app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('validate + errorHandler', () => {
  const logger = createLogger({ silent: true });
  const mk = () => {
    const app = express();
    app.use(express.json());
    app.post(
      '/items/:id',
      validate({
        params: z.object({ id: z.coerce.number().int().positive() }),
        body: z.object({ qty: z.number().int() }).strict(),
      }),
      (req, res) => res.json(req.valid),
    );
    app.get('/boom', () => {
      throw new Error('secret internals');
    });
    app.use(createErrorHandler({ logger }));
    return app;
  };

  it('puts parsed values in req.valid', async () => {
    const res = await request(mk()).post('/items/5').send({ qty: 2 });
    expect(res.body).toEqual({ params: { id: 5 }, body: { qty: 2 } });
  });

  it('rejects invalid input with details [{path,message}] (unknown fields too)', async () => {
    const res = await request(mk()).post('/items/abc').send({ qty: 2, role: 'ADMIN' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const paths = res.body.error.details.map((d) => d.path);
    expect(paths).toContain('params.id');
    expect(paths).toContain('body');
  });

  it('unexpected errors -> generic 500 without stack/message leak', async () => {
    const res = await request(mk()).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
  });
});
