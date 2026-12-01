import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { createProduct, createUser, createCategory } from '../helpers/fixtures.js';
import { placeOrder } from '../helpers/orders.js';
import { createExtEnv, drain, makeEvent, postCallback, waitFor } from '../helpers/ext.js';
import { startDispatcher } from '../../src/modules/integration/dispatcher.js';

let env;
let t;
let seller;
let category;

async function setup(opts) {
  env = await createExtEnv(opts);
  t = env.t;
  seller = await createUser(t.models, 'SELLER');
  category = await createCategory(t.models);
}
const product = (o = {}) =>
  createProduct(t.models, { sellerId: seller.id, categoryId: category.id, stock: 10, ...o });
const stockOf = async (p) => (await t.models.Product.findByPk(p.id)).stock;
const opOf = (orderId) => t.models.ExternalOperation.findOne({ where: { orderId } });
const orderRow = (id) => t.models.Order.findByPk(id);
const historyOf = async (id) =>
  (
    await t.models.OrderStatusHistory.findAll({ where: { orderId: id }, order: [['id', 'ASC']] })
  ).map((h) => `${h.fromStatus ?? '-'}>${h.toStatus}:${h.actorType}`);
const inboundCount = (orderId) =>
  t.models.InboundEvent.count(orderId ? { where: { orderId } } : {});
const cb = (event, opts) => postCallback(request, t.app, event, opts);
const simState = () => fetch(`${env.simUrl}/__state`).then((r) => r.json());

afterEach(async () => {
  const current = env;
  env = null; // each test owns its environment; never close one twice
  await current?.close();
});

describe('EXT — retries, idempotency and failure handling (real simulator)', () => {
  beforeEach(() => setup());

  it('E-01: 500 then 429 then ok -> SUCCEEDED after 3 attempts; order accepted, then DELIVERED', async () => {
    await env.faults({ script: ['500', '429', 'ok'], retryAfterSec: 1 });
    const p = await product();
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 2 }] });

    await drain(env);
    const op = await opOf(order.id);
    expect(op).toMatchObject({
      status: 'SUCCEEDED',
      attempts: 3,
      externalRef: 'SUP-1',
      lastError: null,
      lastStatusCode: 202,
    });
    const o = await orderRow(order.id);
    expect(o.supplierOrderId).toBe('SUP-1');
    expect(['AWAITING_SUPPLIER', 'CONFIRMED', 'SHIPPED', 'DELIVERED']).toContain(o.status);

    const s = await simState();
    expect(s.requests.map((r) => r.fault)).toEqual(['500', '429', 'ok']);
    expect(new Set(s.requests.map((r) => r.key))).toEqual(new Set([`place-order-${order.id}`]));

    await env.sim.idle(); // supplier now calls back
    expect((await orderRow(order.id)).status).toBe('DELIVERED');
    expect(await historyOf(order.id)).toEqual([
      '-&gt;CREATED:CUSTOMER'.replace('&gt;', '>'),
      'CREATED>AWAITING_SUPPLIER:SYSTEM',
      'AWAITING_SUPPLIER>CONFIRMED:SUPPLIER',
      'CONFIRMED>SHIPPED:SUPPLIER',
      'SHIPPED>DELIVERED:SUPPLIER',
    ]);
    expect(await stockOf(p)).toBe(8); // delivered orders keep their stock consumed
  });

  it('E-02: persistent 500s -> exactly maxAttempts (4) requests, op FAILED, order FAILED, stock restored', async () => {
    await env.faults({ script: ['500', '500', '500', '500', '500', '500'] });
    const p = await product();
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 3 }] });
    expect(await stockOf(p)).toBe(7);

    await drain(env);
    expect((await simState()).requests).toHaveLength(4);
    const op = await opOf(order.id);
    expect(op).toMatchObject({ status: 'FAILED', attempts: 4, lastStatusCode: 500 });
    expect(op.lastError).toMatch(/500/);
    expect((await orderRow(order.id)).status).toBe('FAILED');
    expect(await stockOf(p)).toBe(10);
    const hist = await t.models.OrderStatusHistory.findAll({
      where: { orderId: order.id },
      order: [['id', 'ASC']],
    });
    expect(hist.at(-1)).toMatchObject({ toStatus: 'FAILED', actorType: 'SYSTEM' });
    expect(hist.at(-1).reason).toMatch(/supplier integration failed/);

    // nothing is retried afterwards
    await drain(env);
    expect((await simState()).requests).toHaveLength(4);
  });

  it('E-03: timeout then ok -> ONE order at the supplier (same key), op SUCCEEDED with 2 attempts', async () => {
    await env.faults({ script: ['timeout', 'ok'], hangMs: 700 }); // client timeout is 300ms
    const p = await product();
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });

    await drain(env);
    const op = await opOf(order.id);
    expect(op).toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    await env.sim.idle(); // the hanging first request wakes up and finds the order already there
    const s = await simState();
    expect(s.orders).toHaveLength(1);
    expect(s.requests).toHaveLength(2);
    expect(s.requests[0].key).toBe(s.requests[1].key);
    expect((await orderRow(order.id)).status).toBe('DELIVERED');
  });

  it('E-04: a 400 is not retryable -> 1 request, op FAILED, order FAILED, stock restored', async () => {
    await env.faults({ script: ['400'] });
    const p = await product();
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 4 }] });
    await drain(env);
    expect((await simState()).requests).toHaveLength(1);
    expect(await opOf(order.id)).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      lastStatusCode: 400,
    });
    expect((await orderRow(order.id)).status).toBe('FAILED');
    expect(await stockOf(p)).toBe(10);
  });

  it('E-10: order cancelled while its operation is PENDING -> SKIPPED and 0 requests', async () => {
    const p = await product();
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 2 }] });
    await agent.post(`/api/v1/orders/${order.id}/cancel`).send({});
    const results = await drain(env);
    expect(results.map((r) => r.outcome)).toEqual(['SKIPPED']);
    expect(await opOf(order.id)).toMatchObject({
      status: 'SKIPPED',
      attempts: 0,
      lastError: 'order is CANCELLED',
    });
    expect((await simState()).requests).toHaveLength(0);
    expect(await stockOf(p)).toBe(10);
  });

  it('E-12: an IN_PROGRESS operation with an old updatedAt is recovered; no duplicate at the supplier', async () => {
    await env.faults({ autoProgress: false });
    const p = await product();
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });
    const op = await opOf(order.id);

    // The previous process reached the supplier, then died before recording the answer.
    const first = await fetch(`${env.simUrl}/supplier/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': op.idempotencyKey },
      body: JSON.stringify({
        orderRef: String(order.id),
        items: [{ sku: `P-${p.id}`, qty: 1 }],
        callbackUrl: 'http://x/cb',
      }),
    });
    expect(first.status).toBe(202);
    await t.db.sequelize.query(
      "UPDATE external_operations SET status='IN_PROGRESS', attempts=1, updated_at='2020-01-01 00:00:00.000 +00:00' WHERE id=:id",
      { replacements: { id: op.id } },
    );

    expect(await env.integration.recoverStale({ now: new Date() })).toBe(1);
    expect((await opOf(order.id)).status).toBe('PENDING');
    expect(await env.integration.recoverStale({ now: new Date() })).toBe(0);

    await drain(env);
    expect(await opOf(order.id)).toMatchObject({
      status: 'SUCCEEDED',
      attempts: 2,
      externalRef: 'SUP-1',
    });
    const s = await simState();
    expect(s.orders).toHaveLength(1);
    expect(s.requests).toHaveLength(2);
    expect((await orderRow(order.id)).status).toBe('AWAITING_SUPPLIER');
  });

  it('E-12b: IN_PROGRESS inside the lease is left alone', async () => {
    const { order } = await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    const op = await opOf(order.id);
    await op.update({ status: 'IN_PROGRESS', attempts: 1 });
    expect(await env.integration.recoverStale({ now: new Date() })).toBe(0);
    expect((await opOf(order.id)).status).toBe('IN_PROGRESS');
    // and a worker that lost its claim does not overwrite whatever happened meanwhile
    expect((await env.integration.processOperation(op.id)).outcome).toBe('NOT_PENDING');
  });

  it('E-14: 429 with Retry-After: 2 -> next retry is at least min(2000, maxDelayMs) away', async () => {
    await env.faults({ script: ['429'], retryAfterSec: 2 });
    const { order } = await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    const now = new Date(Date.now() + 1000);
    await env.integration.processDueOperations({ now });
    const op = await opOf(order.id);
    expect(op).toMatchObject({ status: 'PENDING', attempts: 1, lastStatusCode: 429 });
    expect(op.lastError).toMatch(/rate limited/);
    expect(op.nextRetryAt.getTime() - now.getTime()).toBe(50); // test maxDelayMs = 50 caps the 2000ms hint
  });

  it('two workers racing for the same operation send ONE request (claim is conditional)', async () => {
    await env.faults({ autoProgress: false });
    const { order } = await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    const op = await opOf(order.id);
    const results = await Promise.all([
      env.integration.processOperation(op.id),
      env.integration.processOperation(op.id),
      env.integration.processOperation(op.id),
    ]);
    expect(results.filter((r) => r.outcome === 'SUCCEEDED')).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'NOT_PENDING')).toHaveLength(2);
    expect((await simState()).requests).toHaveLength(1);
  });

  it('retries are not attempted before nextRetryAt', async () => {
    await env.faults({ script: ['500', 'ok'] });
    await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    const now = new Date(Date.now() + 1000);
    await env.integration.processDueOperations({ now });
    expect(await env.integration.processDueOperations({ now })).toEqual([]); // backing off
    expect((await simState()).requests).toHaveLength(1);
  });

  it('the background dispatcher drives an order to AWAITING_SUPPLIER on its own', async () => {
    await env.faults({ autoProgress: false });
    const { order } = await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    const dispatcher = startDispatcher({
      integrationService: env.integration,
      intervalMs: 25,
      logger: t.ctx.logger,
    });
    try {
      await waitFor(async () => (await orderRow(order.id)).status === 'AWAITING_SUPPLIER');
    } finally {
      await dispatcher.stop();
    }
    expect((await opOf(order.id)).status).toBe('SUCCEEDED');
  });
});

describe('EXT — supplier unreachable', () => {
  it('E-02b: connection refused is retried then fails the order (NETWORK is retryable)', async () => {
    const { createTestApp } = await import('../helpers/testApp.js');
    const tt = await createTestApp({ supplierBaseUrl: 'http://127.0.0.1:1' });
    try {
      const s = await createUser(tt.models, 'SELLER');
      const c = await createCategory(tt.models);
      const p = await createProduct(tt.models, { sellerId: s.id, categoryId: c.id, stock: 5 });
      const { order } = await placeOrder(tt, { lines: [{ product: p, qty: 2 }] });
      const integration = tt.ctx.services.integration;
      const next = (() => {
        let n = new Date();
        return () => (n = new Date(n.getTime() + 10_000));
      })();
      for (let i = 0; i < 8; i++)
        if ((await integration.processDueOperations({ now: next() })).length === 0) break;
      const op = await tt.models.ExternalOperation.findOne({ where: { orderId: order.id } });
      expect(op).toMatchObject({ status: 'FAILED', attempts: 4 });
      expect(op.lastError).toMatch(/network error/);
      expect((await tt.models.Order.findByPk(order.id)).status).toBe('FAILED');
      expect((await tt.models.Product.findByPk(p.id)).stock).toBe(5);
    } finally {
      await tt.close();
    }
  });
});

describe('EXT — inbound callbacks', () => {
  // autoProgress off: tests send the events themselves, deterministically.
  beforeEach(async () => {
    await setup();
    await env.faults({ autoProgress: false });
  });

  const accepted = async () => {
    const p = await product();
    const placed = await placeOrder(t, { lines: [{ product: p, qty: 2 }] });
    await drain(env);
    expect((await orderRow(placed.order.id)).status).toBe('AWAITING_SUPPLIER');
    return {
      ...placed,
      product: p,
      ev: (over = {}) =>
        makeEvent({ orderRef: String(placed.order.id), supplierOrderId: 'SUP-1', ...over }),
    };
  };

  it('E-05: duplicated callbacks (x3 with the same eventId) change each state exactly once', async () => {
    await env.faults({ duplicateCallbacks: true, autoProgress: true });
    const p = await product();
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });
    await drain(env);
    await env.sim.idle();
    expect((await orderRow(order.id)).status).toBe('DELIVERED');
    expect(await historyOf(order.id)).toEqual([
      '-' + '>CREATED:CUSTOMER',
      'CREATED>AWAITING_SUPPLIER:SYSTEM',
      'AWAITING_SUPPLIER>CONFIRMED:SUPPLIER',
      'CONFIRMED>SHIPPED:SUPPLIER',
      'SHIPPED>DELIVERED:SUPPLIER',
    ]);
    expect(await inboundCount(order.id)).toBe(3);
    const outcomes = (await t.models.InboundEvent.findAll({ where: { orderId: order.id } })).map(
      (e) => e.outcome,
    );
    expect(outcomes).toEqual(['APPLIED', 'APPLIED', 'APPLIED']);
    const deliveries = (await simState()).orders[0].deliveries.filter((d) => d.status === 200);
    expect(deliveries.length).toBeGreaterThanOrEqual(9);
  });

  it('E-06: the same eventId again -> 200 duplicate:true, nothing changes', async () => {
    const { order, ev } = await accepted();
    const event = ev({ type: 'CONFIRMED' });
    const first = await cb(event);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ received: true, duplicate: false, outcome: 'APPLIED' });
    const before = await historyOf(order.id);

    const again = await cb(event);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ received: true, duplicate: true, outcome: 'APPLIED' });
    expect(await historyOf(order.id)).toEqual(before);
    expect(await inboundCount(order.id)).toBe(1);
    expect((await orderRow(order.id)).status).toBe('CONFIRMED');
  });

  it('E-07: a NEW eventId for an already-applied state -> ALREADY_APPLIED, history does not grow', async () => {
    const { order, ev } = await accepted();
    await cb(ev({ type: 'CONFIRMED' }));
    const before = await historyOf(order.id);
    const res = await cb(ev({ type: 'CONFIRMED' }));
    expect(res.body).toEqual({ received: true, duplicate: false, outcome: 'ALREADY_APPLIED' });
    expect(await historyOf(order.id)).toEqual(before);
    expect(await inboundCount(order.id)).toBe(2); // the event itself is remembered
  });

  it('E-08: invalid, missing or mismatched signature -> 401 INVALID_SIGNATURE and nothing persisted', async () => {
    const { order, ev } = await accepted();
    const event = ev({ type: 'CONFIRMED' });
    const raw = JSON.stringify(event);
    const attempts = [
      cb(event, { secret: 'wrong-secret' }),
      cb(event, { signature: null }),
      cb(event, { signature: 'deadbeef' }),
    ];
    const [wrongSecret, missing, malformed] = await Promise.all(attempts);
    for (const res of [wrongSecret, missing, malformed]) {
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_SIGNATURE');
    }
    // signature computed for a different body than the one sent (tampering in transit)
    const { sign } = await import('../../src/lib/hmac.js');
    const tampered = await cb(event, {
      raw: raw.replace('CONFIRMED', 'DELIVERED'),
      signature: sign(raw, 'test'),
    });
    expect(tampered.status).toBe(401);
    expect(await inboundCount()).toBe(0);
    expect((await orderRow(order.id)).status).toBe('AWAITING_SUPPLIER');
  });

  it('E-09: CONFIRMED while the order is still CREATED -> 409 ORDER_NOT_READY, not stored; retry after acceptance applies', async () => {
    const p = await product();
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });
    const event = makeEvent({
      orderRef: String(order.id),
      supplierOrderId: 'SUP-1',
      type: 'CONFIRMED',
    });

    const early = await cb(event);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('ORDER_NOT_READY');
    expect(await inboundCount()).toBe(0);
    expect((await orderRow(order.id)).status).toBe('CREATED');

    await drain(env); // our side finally records the supplier's 202
    const retried = await cb(event);
    expect(retried.status).toBe(200);
    expect(retried.body.outcome).toBe('APPLIED');
    expect((await orderRow(order.id)).status).toBe('CONFIRMED');
    expect(await inboundCount(order.id)).toBe(1);
  });

  it('E-11: cancelled before acceptance, then CONFIRMED arrives -> IGNORED_INVALID_TRANSITION', async () => {
    const p = await product();
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 2 }] });
    await agent.post(`/api/v1/orders/${order.id}/cancel`).send({});
    const res = await cb(
      makeEvent({ orderRef: String(order.id), supplierOrderId: 'SUP-1', type: 'CONFIRMED' }),
    );
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('IGNORED_INVALID_TRANSITION');
    expect((await orderRow(order.id)).status).toBe('CANCELLED');
    expect(await stockOf(p)).toBe(10);
  });

  it('E-11b: accepted, then cancelled by the customer, then CONFIRMED arrives -> ignored, still CANCELLED', async () => {
    const { order, agent, product: p, ev } = await accepted();
    await agent.post(`/api/v1/orders/${order.id}/cancel`).send({});
    const res = await cb(ev({ type: 'CONFIRMED' }));
    expect(res.body.outcome).toBe('IGNORED_INVALID_TRANSITION');
    expect((await orderRow(order.id)).status).toBe('CANCELLED');
    expect(await stockOf(p)).toBe(10); // released once, not twice
    // the late SHIPPED / DELIVERED are ignored too
    expect((await cb(ev({ type: 'SHIPPED' }))).body.outcome).toBe('IGNORED_INVALID_TRANSITION');
  });

  it('E-13: REJECTED after acceptance -> AWAITING_SUPPLIER -> FAILED, stock restored', async () => {
    await env.faults({ rejectNext: true, autoProgress: true });
    const p = await product();
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 3 }] });
    await drain(env);
    await env.sim.idle();
    expect((await orderRow(order.id)).status).toBe('FAILED');
    expect(await stockOf(p)).toBe(10);
    expect(await historyOf(order.id)).toEqual([
      '-' + '>CREATED:CUSTOMER',
      'CREATED>AWAITING_SUPPLIER:SYSTEM',
      'AWAITING_SUPPLIER>FAILED:SUPPLIER',
    ]);
    expect((await opOf(order.id)).status).toBe('SUCCEEDED');
  });

  it('events referring to a different supplier order or an unknown order are recorded, not applied', async () => {
    const { order, ev } = await accepted();
    const mismatch = await cb(ev({ supplierOrderId: 'SUP-99' }));
    expect(mismatch.body.outcome).toBe('MISMATCHED_REFERENCE');
    expect((await orderRow(order.id)).status).toBe('AWAITING_SUPPLIER');

    for (const orderRef of ['999999', 'abc', '1; DROP TABLE orders']) {
      const res = await cb(makeEvent({ orderRef }));
      expect(res.body.outcome).toBe('UNKNOWN_ORDER');
    }
    const unknown = await t.models.InboundEvent.findAll({ where: { outcome: 'UNKNOWN_ORDER' } });
    expect(unknown).toHaveLength(3);
    expect(unknown.every((e) => e.orderId === null)).toBe(true);
  });

  it('an out-of-order event (DELIVERED while AWAITING_SUPPLIER) is ignored as an invalid transition', async () => {
    const { order, ev } = await accepted();
    const res = await cb(ev({ type: 'DELIVERED' }));
    expect(res.body.outcome).toBe('IGNORED_INVALID_TRANSITION');
    expect((await orderRow(order.id)).status).toBe('AWAITING_SUPPLIER');
  });

  it('validates the payload (after the signature)', async () => {
    for (const bad of [
      {},
      { eventId: 'e' },
      makeEvent({ type: 'EXPLODED' }),
      makeEvent({ eventId: '' }),
    ]) {
      const res = await cb(bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(await inboundCount()).toBe(0);
  });

  it('concurrent deliveries of the same eventId apply it once', async () => {
    const { order, ev } = await accepted();
    const event = ev({ type: 'CONFIRMED' });
    const results = await Promise.all(Array.from({ length: 6 }, () => cb(event)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.duplicate === false)).toHaveLength(1);
    expect(await inboundCount(order.id)).toBe(1);
    expect((await historyOf(order.id)).filter((h) => h.includes('>CONFIRMED'))).toHaveLength(1);
  });
});

describe('EXT — retry-after honours a larger maxDelay', () => {
  it('E-14b: with maxDelayMs 5000, Retry-After: 2 delays the retry by 2000ms', async () => {
    await setup({ config: { supplier: { maxDelayMs: 5000 } } });
    await env.faults({ script: ['429'], retryAfterSec: 2 });
    const { order } = await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    const now = new Date(Date.now() + 1000);
    await env.integration.processDueOperations({ now });
    const op = await opOf(order.id);
    expect(op.nextRetryAt.getTime() - now.getTime()).toBe(2000);
  });
});
