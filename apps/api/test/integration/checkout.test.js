import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp } from '../helpers/testApp.js';
import { addToCart, createCategory, createProduct, createUser } from '../helpers/fixtures.js';
import { loginAs } from '../helpers/auth.js';

const API = '/api/v1';
let keyCounter = 0;
const newKey = () => `key-${Date.now()}-${++keyCounter}-abcdef`;

describe('checkout', () => {
  let t;
  let seller;
  let category;
  beforeAll(async () => {
    t = await createTestApp();
    seller = await createUser(t.models, 'SELLER');
    category = await createCategory(t.models);
  });
  afterAll(() => t.close());

  const product = (o = {}) =>
    createProduct(t.models, { sellerId: seller.id, categoryId: category.id, ...o });
  const stockOf = async (id) => (await t.models.Product.findByPk(id)).stock;
  const checkout = (agent, key = newKey()) =>
    agent.post(`${API}/orders`).set('Idempotency-Key', key);
  const customer = async () => {
    const user = await createUser(t.models, 'CUSTOMER');
    return { user, agent: await loginAs(t.app, user) };
  };

  it('I-CO-01: success -> 201, stock decremented, cart emptied, outbox PENDING, history -> CREATED', async () => {
    const { user, agent } = await customer();
    const p1 = await product({ stock: 10, priceCents: 1000, title: 'A' });
    const p2 = await product({ stock: 5, priceCents: 250, title: 'B' });
    await addToCart(t.models, user.id, p1.id, 3);
    await addToCart(t.models, user.id, p2.id, 2);

    const res = await checkout(agent);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'CREATED',
      totalCents: 3500,
      supplierOrderId: null,
      isTerminal: false,
      allowedTransitions: ['CANCELLED'],
    });
    expect(res.body.items).toEqual([
      { productId: p1.id, title: 'A', qty: 3, unitPriceCents: 1000, sellerId: seller.id },
      { productId: p2.id, title: 'B', qty: 2, unitPriceCents: 250, sellerId: seller.id },
    ]);
    expect(res.body.history).toEqual([
      expect.objectContaining({
        fromStatus: null,
        toStatus: 'CREATED',
        actorType: 'CUSTOMER',
        reason: null,
      }),
    ]);

    expect(await stockOf(p1.id)).toBe(7);
    expect(await stockOf(p2.id)).toBe(3);
    expect((await agent.get(`${API}/cart`)).body.items).toEqual([]);

    const ops = await t.models.ExternalOperation.findAll({ where: { orderId: res.body.id } });
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      type: 'PLACE_ORDER',
      status: 'PENDING',
      attempts: 0,
      idempotencyKey: `place-order-${res.body.id}`,
    });
    expect(ops[0].nextRetryAt).toBeInstanceOf(Date);

    const hist = await t.models.OrderStatusHistory.findAll({ where: { orderId: res.body.id } });
    expect(hist).toHaveLength(1);
    expect(hist[0].actorId).toBe(user.id);
  });

  it('the order snapshots title and price; later catalog edits do not change it', async () => {
    const { user, agent } = await customer();
    const p = await product({ stock: 5, priceCents: 900, title: 'Before' });
    await addToCart(t.models, user.id, p.id, 1);
    const res = await checkout(agent);
    await t.models.Product.update({ title: 'After', priceCents: 1 }, { where: { id: p.id } });
    const item = await t.models.OrderItem.findOne({ where: { orderId: res.body.id } });
    expect(item).toMatchObject({
      titleSnapshot: 'Before',
      unitPriceCents: 900,
      sellerId: seller.id,
    });
  });

  it('I-CO-02: same Idempotency-Key twice -> 200, same id, stock decremented once', async () => {
    const { user, agent } = await customer();
    const p = await product({ stock: 10 });
    await addToCart(t.models, user.id, p.id, 4);
    const key = newKey();

    const first = await checkout(agent, key);
    expect(first.status).toBe(201);
    // cart refilled with something else: the replay must not recompute anything
    await addToCart(t.models, user.id, p.id, 1);
    const second = await checkout(agent, key);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(second.body.totalCents).toBe(first.body.totalCents);

    expect(await stockOf(p.id)).toBe(6);
    expect(await t.models.Order.count({ where: { customerId: user.id } })).toBe(1);
    expect(await t.models.ExternalOperation.count({ where: { orderId: first.body.id } })).toBe(1);
    expect((await agent.get(`${API}/cart`)).body.items).toHaveLength(1); // untouched by the replay
  });

  it('the key is scoped per customer', async () => {
    const a = await customer();
    const b = await customer();
    const p = await product({ stock: 10 });
    await addToCart(t.models, a.user.id, p.id, 1);
    await addToCart(t.models, b.user.id, p.id, 1);
    const key = newKey();
    const ra = await checkout(a.agent, key);
    const rb = await checkout(b.agent, key);
    expect(ra.status).toBe(201);
    expect(rb.status).toBe(201);
    expect(rb.body.id).not.toBe(ra.body.id);
  });

  it('I-CO-02b: the same key sent concurrently creates exactly one order', async () => {
    const { user, agent } = await customer();
    const p = await product({ stock: 10 });
    await addToCart(t.models, user.id, p.id, 2);
    const key = newKey();
    const results = await Promise.all(Array.from({ length: 6 }, () => checkout(agent, key)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(5);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await stockOf(p.id)).toBe(8);
    expect(await t.models.Order.count({ where: { customerId: user.id } })).toBe(1);
  });

  it('I-CO-03: missing / malformed key -> 400; empty cart -> 400', async () => {
    const { user, agent } = await customer();
    const p = await product({ stock: 3 });
    await addToCart(t.models, user.id, p.id, 1);

    const none = await agent.post(`${API}/orders`);
    expect(none.status).toBe(400);
    expect(none.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    for (const bad of ['short', 'has spaces in it!', 'x'.repeat(101)]) {
      const res = await checkout(agent, bad);
      expect(res.status, bad).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(await stockOf(p.id)).toBe(3);

    const empty = await customer();
    const res = await checkout(empty.agent);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('CART_EMPTY');
  });

  it('I-CO-03: archived product -> 409 PRODUCT_UNAVAILABLE and nothing changes', async () => {
    const { user, agent } = await customer();
    const ok = await product({ stock: 5 });
    const gone = await product({ stock: 5 });
    await addToCart(t.models, user.id, ok.id, 1);
    await addToCart(t.models, user.id, gone.id, 1);
    await t.models.Product.update({ status: 'ARCHIVED' }, { where: { id: gone.id } });

    const res = await checkout(agent);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PRODUCT_UNAVAILABLE');
    expect(res.body.error.details).toEqual([{ productId: gone.id }]);
    expect(await stockOf(ok.id)).toBe(5);
    expect(await stockOf(gone.id)).toBe(5);
    expect(await t.models.Order.count({ where: { customerId: user.id } })).toBe(0);
    expect((await agent.get(`${API}/cart`)).body.items).toHaveLength(2); // cart kept
  });

  it('I-CO-04: second product short on stock -> 409 and the first is NOT decremented', async () => {
    const { user, agent } = await customer();
    const fine = await product({ stock: 10 });
    const scarce = await product({ stock: 1 });
    await addToCart(t.models, user.id, fine.id, 4);
    await addToCart(t.models, user.id, scarce.id, 3);

    const res = await checkout(agent);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('OUT_OF_STOCK');
    expect(res.body.error.details).toEqual([{ productId: scarce.id, requested: 3, available: 1 }]);
    expect(await stockOf(fine.id)).toBe(10);
    expect(await stockOf(scarce.id)).toBe(1);
    expect(await t.models.Order.count({ where: { customerId: user.id } })).toBe(0);
    expect(await t.models.ExternalOperation.count()).toBe(await t.models.Order.count());
    expect((await agent.get(`${API}/cart`)).body.items).toHaveLength(2);
  });

  it('reports every short product at once', async () => {
    const { user, agent } = await customer();
    const a = await product({ stock: 1 });
    const b = await product({ stock: 0 });
    await addToCart(t.models, user.id, a.id, 2);
    await addToCart(t.models, user.id, b.id, 1);
    const res = await checkout(agent);
    expect(res.body.error.details).toEqual([
      { productId: a.id, requested: 2, available: 1 },
      { productId: b.id, requested: 1, available: 0 },
    ]);
  });

  it('I-CO-05: 20 customers race for 5 units -> exactly 5 x 201, 15 x 409, stock 0, 5 orders', async () => {
    const p = await product({ stock: 5 });
    const agents = [];
    for (let i = 0; i < 20; i++) {
      const { user, agent } = await customer();
      await addToCart(t.models, user.id, p.id, 1);
      agents.push(agent);
    }
    const before = await t.models.Order.count();

    const results = await Promise.all(agents.map((a) => checkout(a)));
    const created = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409);
    expect(created).toHaveLength(5);
    expect(rejected).toHaveLength(15);
    expect(rejected.every((r) => r.body.error.code === 'OUT_OF_STOCK')).toBe(true);
    expect(await stockOf(p.id)).toBe(0);
    expect((await t.models.Order.count()) - before).toBe(5);
    expect(await t.models.OrderItem.sum('qty', { where: { productId: p.id } })).toBe(5);
  });

  it('concurrent checkouts with qty > 1 never oversell', async () => {
    const p = await product({ stock: 7 });
    const agents = [];
    for (let i = 0; i < 10; i++) {
      const { user, agent } = await customer();
      await addToCart(t.models, user.id, p.id, 2);
      agents.push(agent);
    }
    const results = await Promise.all(agents.map((a) => checkout(a)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3); // 3 x 2 = 6 <= 7
    expect(await stockOf(p.id)).toBe(1);
  });

  it('only customers can check out', async () => {
    expect(
      (await request(t.app).post(`${API}/orders`).set('Idempotency-Key', newKey())).status,
    ).toBe(401);
    const s = await loginAs(t.app, await createUser(t.models, 'SELLER'));
    expect((await checkout(s)).status).toBe(403);
  });

  it('I-CO-06: the database itself refuses negative stock', async () => {
    const p = await product({ stock: 1 });
    await expect(t.models.Product.update({ stock: -1 }, { where: { id: p.id } })).rejects.toThrow();
    expect(await stockOf(p.id)).toBe(1);
  });
});
