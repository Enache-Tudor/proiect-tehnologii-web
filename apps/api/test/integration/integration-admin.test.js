import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp } from '../helpers/testApp.js';
import { createCategory, createProduct, createUser } from '../helpers/fixtures.js';
import { loginAs } from '../helpers/auth.js';
import { placeOrder } from '../helpers/orders.js';

const API = '/api/v1';

describe('admin integration endpoints', () => {
  let t;
  let admin;
  let customer;
  let product;
  const orders = {};

  beforeAll(async () => {
    t = await createTestApp();
    admin = await loginAs(t.app, await createUser(t.models, 'ADMIN'));
    customer = await loginAs(t.app, await createUser(t.models, 'CUSTOMER'));
    const seller = await createUser(t.models, 'SELLER');
    const category = await createCategory(t.models);
    product = await createProduct(t.models, {
      sellerId: seller.id,
      categoryId: category.id,
      stock: 100,
    });

    // four orders, one operation in each of four states
    for (const name of ['pending', 'succeeded', 'failed', 'skipped']) {
      orders[name] = (await placeOrder(t, { lines: [{ product, qty: 1 }] })).order.id;
    }
    const setOp = (orderId, values) =>
      t.models.ExternalOperation.update(values, { where: { orderId } });
    await setOp(orders.pending, {
      attempts: 2,
      lastError: 'rate limited',
      lastStatusCode: 429,
      nextRetryAt: new Date(Date.now() + 3_600_000),
    });
    await setOp(orders.succeeded, {
      status: 'SUCCEEDED',
      attempts: 1,
      externalRef: 'SUP-1',
      lastStatusCode: 202,
    });
    await setOp(orders.failed, {
      status: 'FAILED',
      attempts: 4,
      lastStatusCode: 500,
      lastError: 'supplier error 500',
    });
    await setOp(orders.skipped, {
      status: 'SKIPPED',
      attempts: 0,
      lastError: 'order is CANCELLED',
    });
  });
  afterAll(() => t.close());

  it('requires ADMIN (401 anonymous, 403 customer)', async () => {
    for (const [method, path] of [
      ['get', '/admin/integrations/operations'],
      ['get', '/admin/integrations/stats'],
      ['post', '/admin/integrations/operations/1/retry-now'],
    ]) {
      expect((await request(t.app)[method](`${API}${path}`)).status).toBe(401);
      expect((await customer[method](`${API}${path}`)).status).toBe(403);
    }
  });

  it('lists operations with the contract DTO, filters and pagination', async () => {
    const all = await admin.get(`${API}/admin/integrations/operations`);
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ page: 1, pageSize: 20, total: 4, totalPages: 1 });
    const pending = all.body.items.find((o) => o.orderId === orders.pending);
    expect(pending).toEqual({
      id: expect.any(Number),
      orderId: orders.pending,
      type: 'PLACE_ORDER',
      status: 'PENDING',
      attempts: 2,
      nextRetryAt: expect.any(String),
      lastError: 'rate limited',
      lastStatusCode: 429,
      externalRef: null,
      updatedAt: expect.any(String),
    });

    const failed = await admin.get(`${API}/admin/integrations/operations?status=FAILED`);
    expect(failed.body.items.map((o) => o.orderId)).toEqual([orders.failed]);
    const byOrder = await admin.get(
      `${API}/admin/integrations/operations?orderId=${orders.succeeded}`,
    );
    expect(byOrder.body.items.map((o) => o.status)).toEqual(['SUCCEEDED']);
    const paged = await admin.get(`${API}/admin/integrations/operations?pageSize=3&page=2`);
    expect(paged.body.items).toHaveLength(1);
    expect(paged.body.totalPages).toBe(2);
    expect((await admin.get(`${API}/admin/integrations/operations?status=NOPE`)).status).toBe(400);
  });

  it('stats: byStatus (zero-filled), avgAttempts, failedLast24h', async () => {
    const res = await admin.get(`${API}/admin/integrations/stats`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      byStatus: { PENDING: 1, IN_PROGRESS: 0, SUCCEEDED: 1, FAILED: 1, SKIPPED: 1 },
      avgAttempts: 1.75, // (2 + 1 + 4 + 0) / 4
      failedLast24h: 1,
    });
  });

  it('stats on an empty system are all zeros', async () => {
    const empty = await createTestApp();
    try {
      const a = await loginAs(empty.app, await createUser(empty.models, 'ADMIN'));
      expect((await a.get(`${API}/admin/integrations/stats`)).body).toEqual({
        byStatus: { PENDING: 0, IN_PROGRESS: 0, SUCCEEDED: 0, FAILED: 0, SKIPPED: 0 },
        avgAttempts: 0,
        failedLast24h: 0,
      });
    } finally {
      await empty.close();
    }
  });

  it('retry-now: PENDING -> due immediately; any other status -> 409; unknown -> 404', async () => {
    const op = await t.models.ExternalOperation.findOne({ where: { orderId: orders.pending } });
    expect(op.nextRetryAt.getTime()).toBeGreaterThan(Date.now() + 3_000_000);
    const before = Date.now();
    const res = await admin.post(`${API}/admin/integrations/operations/${op.id}/retry-now`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: op.id, status: 'PENDING' });
    expect(new Date(res.body.nextRetryAt).getTime()).toBeLessThanOrEqual(Date.now());
    expect(new Date(res.body.nextRetryAt).getTime()).toBeGreaterThanOrEqual(before - 1000);

    for (const name of ['succeeded', 'failed', 'skipped']) {
      const other = await t.models.ExternalOperation.findOne({ where: { orderId: orders[name] } });
      const conflict = await admin.post(
        `${API}/admin/integrations/operations/${other.id}/retry-now`,
      );
      expect(conflict.status, name).toBe(409);
      expect(conflict.body.error.code).toBe('CONFLICT');
      expect((await other.reload()).status).not.toBe('PENDING'); // FAILED cannot be restarted
    }
    expect((await admin.post(`${API}/admin/integrations/operations/999999/retry-now`)).status).toBe(
      404,
    );
    expect((await admin.post(`${API}/admin/integrations/operations/abc/retry-now`)).status).toBe(
      400,
    );
  });

  it('the admin order detail shows the operation too', async () => {
    const res = await admin.get(`${API}/admin/orders/${orders.failed}`);
    expect(res.body.operations).toEqual([
      expect.objectContaining({ status: 'FAILED', attempts: 4 }),
    ]);
  });

  it('GET /health reports the dispatcher as running once it is attached', async () => {
    expect((await request(t.app).get(`${API}/health`)).body.dispatcher).toBe('disabled');
    t.ctx.dispatcher = { stop: async () => {} };
    try {
      expect((await request(t.app).get(`${API}/health`)).body.dispatcher).toBe('running');
    } finally {
      t.ctx.dispatcher = null;
    }
  });
});
