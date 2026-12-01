import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp } from '../helpers/testApp.js';
import { createCategory, createProduct, createUser } from '../helpers/fixtures.js';
import { loginAs } from '../helpers/auth.js';
import { placeOrder, system } from '../helpers/orders.js';

const API = '/api/v1';

describe('orders — reading and ownership', () => {
  let t;
  let sellerA;
  let sellerB;
  let category;
  let admin;
  beforeAll(async () => {
    t = await createTestApp();
    sellerA = await createUser(t.models, 'SELLER');
    sellerB = await createUser(t.models, 'SELLER');
    category = await createCategory(t.models);
    admin = await loginAs(t.app, await createUser(t.models, 'ADMIN'));
  });
  afterAll(() => t.close());

  const product = (seller, o = {}) =>
    createProduct(t.models, { sellerId: seller.id, categoryId: category.id, ...o });

  it("I-PE-03: customer B cannot see or cancel customer A's order (404, nothing changes)", async () => {
    const p = await product(sellerA, { stock: 5 });
    const a = await placeOrder(t, { lines: [{ product: p, qty: 2 }] });
    const b = await loginAs(t.app, await createUser(t.models, 'CUSTOMER'));

    expect((await b.get(`${API}/orders/${a.order.id}`)).status).toBe(404);
    const cancel = await b.post(`${API}/orders/${a.order.id}/cancel`).send({});
    expect(cancel.status).toBe(404);
    expect(cancel.body.error.code).toBe('NOT_FOUND');
    expect((await t.models.Order.findByPk(a.order.id)).status).toBe('CREATED');
    expect((await t.models.Product.findByPk(p.id)).stock).toBe(3);
    expect((await b.get(`${API}/orders`)).body.items).toEqual([]);
    // the owner and an admin do see it
    expect((await a.agent.get(`${API}/orders/${a.order.id}`)).status).toBe(200);
    expect((await admin.get(`${API}/admin/orders/${a.order.id}`)).status).toBe(200);
    // unknown and foreign ids are indistinguishable
    expect((await b.get(`${API}/orders/999999`)).body).toEqual(
      (await b.get(`${API}/orders/${a.order.id}`)).body,
    );
  });

  it('role guards: anonymous 401; seller/admin cannot use the customer endpoints', async () => {
    expect((await request(t.app).get(`${API}/orders`)).status).toBe(401);
    expect((await request(t.app).get(`${API}/orders/1`)).status).toBe(401);
    for (const role of ['SELLER', 'ADMIN']) {
      const a = await loginAs(t.app, await createUser(t.models, role));
      expect((await a.get(`${API}/orders`)).status).toBe(403);
    }
    const customer = await loginAs(t.app, await createUser(t.models, 'CUSTOMER'));
    expect((await customer.get(`${API}/admin/orders`)).status).toBe(403);
    expect((await customer.get(`${API}/seller/orders`)).status).toBe(403);
  });

  it('customer list: own orders only, newest/oldest, status filter, pagination, list DTO', async () => {
    const p = await product(sellerA, { stock: 100 });
    const user = await createUser(t.models, 'CUSTOMER');
    const agent = await loginAs(t.app, user);
    const ids = [];
    for (let i = 0; i < 5; i++) {
      ids.push((await placeOrder(t, { user, agent, lines: [{ product: p, qty: 1 }] })).order.id);
      await t.models.Order.update(
        { createdAt: new Date(Date.UTC(2026, 0, 1 + i)) },
        { where: { id: ids[i] }, silent: true },
      );
    }
    await system(t, ids[0], 'AWAITING_SUPPLIER');
    await placeOrder(t, { lines: [{ product: p, qty: 1 }] }); // someone else's

    const newest = await agent.get(`${API}/orders`);
    expect(newest.body).toMatchObject({ page: 1, pageSize: 20, total: 5, totalPages: 1 });
    expect(newest.body.items.map((o) => o.id)).toEqual([...ids].reverse());
    const first = newest.body.items[0];
    expect(first).not.toHaveProperty('history');
    expect(first).toMatchObject({
      itemCount: 1,
      status: 'CREATED',
      allowedTransitions: ['CANCELLED'],
    });
    expect(first.items).toHaveLength(1);

    expect((await agent.get(`${API}/orders?sort=oldest`)).body.items.map((o) => o.id)).toEqual(ids);
    expect(
      (await agent.get(`${API}/orders?status=AWAITING_SUPPLIER`)).body.items.map((o) => o.id),
    ).toEqual([ids[0]]);

    const p1 = await agent.get(`${API}/orders?pageSize=2&page=1`);
    const p3 = await agent.get(`${API}/orders?pageSize=2&page=3`);
    expect(p1.body).toMatchObject({ total: 5, totalPages: 3 });
    expect(p1.body.items).toHaveLength(2);
    expect(p3.body.items).toHaveLength(1);

    for (const q of ['status=NOPE', 'sort=random', 'page=0']) {
      expect((await agent.get(`${API}/orders?${q}`)).status, q).toBe(400);
    }
  });

  it('I-PE-04: a seller sees only the orders containing their products, and only their lines', async () => {
    const pa1 = await product(sellerA, { stock: 50, priceCents: 1000, title: 'A1' });
    const pa2 = await product(sellerA, { stock: 50, priceCents: 200, title: 'A2' });
    const pb = await product(sellerB, { stock: 50, priceCents: 5000, title: 'B1' });
    const mixed = await placeOrder(t, {
      lines: [
        { product: pa1, qty: 2 },
        { product: pb, qty: 1 },
        { product: pa2, qty: 3 },
      ],
    });
    const onlyB = await placeOrder(t, { lines: [{ product: pb, qty: 1 }] });

    const agentA = await loginAs(t.app, sellerA);
    const res = await agentA.get(`${API}/seller/orders`);
    expect(res.status).toBe(200);
    const ids = res.body.items.map((o) => o.id);
    expect(ids).toContain(mixed.order.id);
    expect(ids).not.toContain(onlyB.order.id);

    const order = res.body.items.find((o) => o.id === mixed.order.id);
    expect(order.items.map((i) => i.title).sort()).toEqual(['A1', 'A2']);
    expect(order.items.every((i) => i.sellerId === sellerA.id)).toBe(true);
    expect(order.itemCount).toBe(2);
    expect(order.totalCents).toBe(2 * 1000 + 3 * 200); // seller's subtotal, not the whole order
    expect(mixed.order.totalCents).toBe(2 * 1000 + 5000 + 3 * 200);
    expect(order).not.toHaveProperty('history');

    const agentB = await loginAs(t.app, sellerB);
    const resB = await agentB.get(`${API}/seller/orders`);
    expect(resB.body.items.find((o) => o.id === mixed.order.id).items.map((i) => i.title)).toEqual([
      'B1',
    ]);

    const stranger = await loginAs(t.app, await createUser(t.models, 'SELLER'));
    expect((await stranger.get(`${API}/seller/orders`)).body).toMatchObject({
      items: [],
      total: 0,
    });
  });

  it('seller list: status filter and pagination', async () => {
    const seller = await createUser(t.models, 'SELLER');
    const agent = await loginAs(t.app, seller);
    const p = await product(seller, { stock: 100 });
    const made = [];
    for (let i = 0; i < 3; i++)
      made.push((await placeOrder(t, { lines: [{ product: p, qty: 1 }] })).order.id);
    await system(t, made[0], 'AWAITING_SUPPLIER');
    expect(
      (await agent.get(`${API}/seller/orders?status=AWAITING_SUPPLIER`)).body.items.map(
        (o) => o.id,
      ),
    ).toEqual([made[0]]);
    const pg = await agent.get(`${API}/seller/orders?pageSize=2`);
    expect(pg.body).toMatchObject({ total: 3, totalPages: 2 });
    expect(pg.body.items).toHaveLength(2);
    expect((await agent.get(`${API}/seller/orders?status=NOPE`)).status).toBe(400);
  });

  it('admin list: filters by status / customer / date range; validates the range', async () => {
    const p = await product(sellerA, { stock: 100 });
    const c1 = await createUser(t.models, 'CUSTOMER');
    const c2 = await createUser(t.models, 'CUSTOMER');
    const o1 = await placeOrder(t, { user: c1, lines: [{ product: p, qty: 1 }] });
    const o2 = await placeOrder(t, { user: c1, lines: [{ product: p, qty: 1 }] });
    const o3 = await placeOrder(t, { user: c2, lines: [{ product: p, qty: 1 }] });
    await t.models.Order.update(
      { createdAt: new Date('2026-02-10T12:00:00Z') },
      { where: { id: o1.order.id }, silent: true },
    );
    await t.models.Order.update(
      { createdAt: new Date('2026-02-20T12:00:00Z') },
      { where: { id: o2.order.id }, silent: true },
    );
    await system(t, o3.order.id, 'AWAITING_SUPPLIER');

    const idsOf = async (q) =>
      (await admin.get(`${API}/admin/orders?${q}`)).body.items.map((o) => o.id);
    expect(await idsOf(`customerId=${c1.id}&sort=oldest`)).toEqual([o1.order.id, o2.order.id]);
    expect(await idsOf(`customerId=${c2.id}&status=AWAITING_SUPPLIER`)).toEqual([o3.order.id]);
    expect(await idsOf(`customerId=${c2.id}&status=CREATED`)).toEqual([]);
    expect(await idsOf(`customerId=${c1.id}&from=2026-02-15`)).toEqual([o2.order.id]);
    expect(await idsOf(`customerId=${c1.id}&to=2026-02-10`)).toEqual([o1.order.id]); // whole day included
    expect(await idsOf(`customerId=${c1.id}&from=2026-02-01&to=2026-02-28`)).toEqual([
      o2.order.id,
      o1.order.id,
    ]);
    expect((await admin.get(`${API}/admin/orders?from=2026-03-01&to=2026-02-01`)).status).toBe(400);
    expect((await admin.get(`${API}/admin/orders?from=garbage`)).status).toBe(400);
    const all = await admin.get(`${API}/admin/orders?pageSize=2`);
    expect(all.body.items).toHaveLength(2);
    expect(all.body.total).toBeGreaterThanOrEqual(3);
    expect(all.body.items[0]).not.toHaveProperty('history');
  });

  it('admin order detail includes outbox operations and inbound events', async () => {
    const p = await product(sellerA, { stock: 10 });
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });
    await t.models.InboundEvent.create({
      eventId: 'evt-detail-1',
      orderId: order.id,
      type: 'CONFIRMED',
      outcome: 'APPLIED',
    });

    const res = await admin.get(`${API}/admin/orders/${order.id}`);
    expect(res.status).toBe(200);
    expect(res.body.history).toHaveLength(1);
    expect(res.body.operations).toEqual([
      expect.objectContaining({
        orderId: order.id,
        type: 'PLACE_ORDER',
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        lastStatusCode: null,
        externalRef: null,
      }),
    ]);
    expect(res.body.inboundEvents).toEqual([
      {
        eventId: 'evt-detail-1',
        type: 'CONFIRMED',
        outcome: 'APPLIED',
        createdAt: expect.any(String),
      },
    ]);
    expect((await admin.get(`${API}/admin/orders/999999`)).status).toBe(404);
  });
});
