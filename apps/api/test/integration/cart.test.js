import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createTestApp } from '../helpers/testApp.js';
import { addToCart, createProduct, createUser } from '../helpers/fixtures.js';
import { loginAs } from '../helpers/auth.js';

const API = '/api/v1';

describe('cart', () => {
  let t;
  let user;
  let agent;
  beforeAll(async () => {
    t = await createTestApp();
    user = await createUser(t.models, 'CUSTOMER');
    agent = await loginAs(t.app, user);
  });
  afterAll(() => t.close());

  it('only customers: anon 401, seller/admin 403', async () => {
    expect((await request(t.app).get(`${API}/cart`)).status).toBe(401);
    for (const role of ['SELLER', 'ADMIN']) {
      const a = await loginAs(t.app, await createUser(t.models, role));
      expect((await a.get(`${API}/cart`)).status).toBe(403);
      expect((await a.put(`${API}/cart/items/1`).send({ qty: 1 })).status).toBe(403);
    }
  });

  it('empty cart, then PUT sets an absolute qty (not additive) with computed totals', async () => {
    const empty = await agent.get(`${API}/cart`);
    expect(empty.body).toEqual({ items: [], totalCents: 0 });

    const lamp = await createProduct(t.models, { priceCents: 12999, stock: 8, title: 'Lamp' });
    const other = await createProduct(t.models, { priceCents: 500, stock: 3, title: 'Mug' });
    await agent.put(`${API}/cart/items/${lamp.id}`).send({ qty: 2 });
    const again = await agent.put(`${API}/cart/items/${lamp.id}`).send({ qty: 3 });
    expect(again.status).toBe(200);
    await agent.put(`${API}/cart/items/${other.id}`).send({ qty: 5 }); // more than stock is allowed here

    const cart = (await agent.get(`${API}/cart`)).body;
    expect(cart.items).toEqual([
      {
        productId: lamp.id,
        title: 'Lamp',
        unitPriceCents: 12999,
        qty: 3,
        available: 8,
        lineTotalCents: 38997,
        status: 'ACTIVE',
      },
      {
        productId: other.id,
        title: 'Mug',
        unitPriceCents: 500,
        qty: 5,
        available: 3,
        lineTotalCents: 2500,
        status: 'ACTIVE',
      },
    ]);
    expect(cart.totalCents).toBe(41497);
  });

  it('validates qty and ids; unknown product 404; archived / own product 409', async () => {
    const p = await createProduct(t.models);
    for (const qty of [0, 101, 1.5, '2', -1]) {
      expect((await agent.put(`${API}/cart/items/${p.id}`).send({ qty })).status, `${qty}`).toBe(
        400,
      );
    }
    expect((await agent.put(`${API}/cart/items/${p.id}`).send({})).status).toBe(400);
    expect((await agent.put(`${API}/cart/items/${p.id}`).send({ qty: 1, userId: 2 })).status).toBe(
      400,
    );
    expect((await agent.put(`${API}/cart/items/abc`).send({ qty: 1 })).status).toBe(400);
    expect((await agent.put(`${API}/cart/items/999999`).send({ qty: 1 })).status).toBe(404);

    const archived = await createProduct(t.models, { status: 'ARCHIVED' });
    const res = await agent.put(`${API}/cart/items/${archived.id}`).send({ qty: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PRODUCT_UNAVAILABLE');

    const own = await createProduct(t.models, { sellerId: user.id });
    const mine = await agent.put(`${API}/cart/items/${own.id}`).send({ qty: 1 });
    expect(mine.status).toBe(409);
  });

  it('DELETE item returns the cart (idempotent); DELETE cart empties it (204)', async () => {
    const fresh = await createUser(t.models, 'CUSTOMER');
    const a = await loginAs(t.app, fresh);
    const p1 = await createProduct(t.models);
    const p2 = await createProduct(t.models);
    await a.put(`${API}/cart/items/${p1.id}`).send({ qty: 1 });
    await a.put(`${API}/cart/items/${p2.id}`).send({ qty: 1 });

    const after = await a.delete(`${API}/cart/items/${p1.id}`);
    expect(after.status).toBe(200);
    expect(after.body.items.map((i) => i.productId)).toEqual([p2.id]);
    expect((await a.delete(`${API}/cart/items/${p1.id}`)).status).toBe(200);

    expect((await a.delete(`${API}/cart`)).status).toBe(204);
    expect((await a.get(`${API}/cart`)).body.items).toEqual([]);
  });

  it('carts are per user and an archived product shows as unavailable', async () => {
    const a = await createUser(t.models, 'CUSTOMER');
    const b = await createUser(t.models, 'CUSTOMER');
    const p = await createProduct(t.models, { stock: 4 });
    await addToCart(t.models, a.id, p.id, 2);
    const agentB = await loginAs(t.app, b);
    expect((await agentB.get(`${API}/cart`)).body.items).toEqual([]);

    await t.models.Product.update({ status: 'ARCHIVED' }, { where: { id: p.id } });
    const item = (await (await loginAs(t.app, a)).get(`${API}/cart`)).body.items[0];
    expect(item).toMatchObject({ status: 'ARCHIVED', available: 0, qty: 2 });
  });
});
