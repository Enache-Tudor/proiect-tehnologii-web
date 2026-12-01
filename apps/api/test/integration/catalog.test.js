import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp } from '../helpers/testApp.js';
import { createCategory, createProduct, createUser } from '../helpers/fixtures.js';
import { loginAs } from '../helpers/auth.js';
import request from 'supertest';

const API = '/api/v1';

describe('public catalog', () => {
  let t;
  let seller;
  let catA;
  let catB;
  beforeAll(async () => {
    t = await createTestApp();
    seller = await createUser(t.models, 'SELLER');
    catA = await createCategory(t.models, { name: 'Alpha' });
    catB = await createCategory(t.models, { name: 'Beta' });
    // 25 products, distinct createdAt, mixed prices/stock/categories
    for (let i = 0; i < 25; i++) {
      await createProduct(t.models, {
        sellerId: seller.id,
        categoryId: i % 2 ? catA.id : catB.id,
        title: `Item ${String(i).padStart(2, '0')}`,
        priceCents: 1000 + i * 100,
        stock: i % 5 === 0 ? 0 : 10,
        createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
      });
    }
    await createProduct(t.models, {
      sellerId: seller.id,
      categoryId: catA.id,
      title: 'Hidden',
      status: 'ARCHIVED',
    });
  });
  afterAll(() => t.close());

  const list = (query = {}) => request(t.app).get(`${API}/products`).query(query);

  it('I-CA-01: consecutive pages have no overlaps or gaps; total is correct', async () => {
    const seen = [];
    let pages = 0;
    for (let page = 1; page <= 3; page++) {
      const res = await list({ page, pageSize: 10 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ page, pageSize: 10, total: 25, totalPages: 3 });
      seen.push(...res.body.items.map((p) => p.id));
      pages++;
    }
    expect(pages).toBe(3);
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    const beyond = await list({ page: 4, pageSize: 10 });
    expect(beyond.body.items).toEqual([]);
    expect(beyond.body.total).toBe(25);
  });

  it('I-CA-01: pagination is stable when many rows tie on the sort key', async () => {
    const tie = await createTestApp();
    try {
      const s = await createUser(tie.models, 'SELLER');
      const c = await createCategory(tie.models);
      const same = new Date(Date.UTC(2026, 0, 1));
      for (let i = 0; i < 12; i++) {
        await createProduct(tie.models, {
          sellerId: s.id,
          categoryId: c.id,
          priceCents: 500,
          createdAt: same,
        });
      }
      for (const sort of ['newest', 'price_asc', 'price_desc', 'title_asc']) {
        const ids = [];
        for (let page = 1; page <= 4; page++) {
          const res = await request(tie.app)
            .get(`${API}/products`)
            .query({ sort, page, pageSize: 3 });
          ids.push(...res.body.items.map((p) => p.id));
        }
        expect(new Set(ids).size, sort).toBe(12);
      }
    } finally {
      await tie.close();
    }
  });

  it('I-CA-02: filters by category, price range, q, inStock; minPrice > maxPrice -> 400', async () => {
    const byCat = await list({ categoryId: catA.id, pageSize: 100 });
    expect(byCat.body.items.every((p) => p.category.id === catA.id)).toBe(true);
    expect(byCat.body.total).toBe(12); // odd i in 0..24

    const range = await list({ minPrice: 1500, maxPrice: 1800, pageSize: 100 });
    expect(range.body.items.map((p) => p.priceCents).sort()).toEqual([1500, 1600, 1700, 1800]);

    const q = await list({ q: 'item 07' });
    expect(q.body.items.map((p) => p.title)).toEqual(['Item 07']);

    const inStock = await list({ inStock: 'true', pageSize: 100 });
    expect(inStock.body.total).toBe(20);
    expect(inStock.body.items.every((p) => p.stock > 0)).toBe(true);

    const combined = await list({
      categoryId: catA.id,
      minPrice: 2000,
      inStock: 'true',
      pageSize: 100,
    });
    expect(
      combined.body.items.every(
        (p) => p.category.id === catA.id && p.priceCents >= 2000 && p.stock > 0,
      ),
    ).toBe(true);

    const sellerFilter = await list({ sellerId: seller.id, pageSize: 100 });
    expect(sellerFilter.body.total).toBe(25);

    const bad = await list({ minPrice: 5000, maxPrice: 100 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('q treats LIKE wildcards literally and cannot inject SQL', async () => {
    expect((await list({ q: '%' })).body.total).toBe(0);
    expect((await list({ q: '_' })).body.total).toBe(0);
    const inj = await list({ q: "'; DROP TABLE products; --" });
    expect(inj.status).toBe(200);
    expect(inj.body.total).toBe(0);
    expect((await list()).body.total).toBe(25);
  });

  it('rejects bad paging / sort params', async () => {
    for (const q of [
      { page: 0 },
      { pageSize: 101 },
      { pageSize: 'x' },
      { sort: 'cheapest' },
      { inStock: 'maybe' },
    ]) {
      expect((await list(q)).status, JSON.stringify(q)).toBe(400);
    }
  });

  it('I-CA-03: sorts return the right order; ARCHIVED products are not public', async () => {
    const get = async (sort) => (await list({ sort, pageSize: 100 })).body.items;

    const newest = await get('newest');
    expect(newest[0].title).toBe('Item 24');
    expect(newest.map((p) => p.createdAt)).toEqual(
      [...newest.map((p) => p.createdAt)].sort().reverse(),
    );

    const asc = (await get('price_asc')).map((p) => p.priceCents);
    expect(asc).toEqual([...asc].sort((a, b) => a - b));
    const desc = (await get('price_desc')).map((p) => p.priceCents);
    expect(desc).toEqual([...desc].sort((a, b) => b - a));
    const titles = (await get('title_asc')).map((p) => p.title);
    expect(titles).toEqual([...titles].sort());
    expect((await list()).body.items[0].title).toBe('Item 24'); // default = newest

    const all = await get('newest');
    expect(all.some((p) => p.title === 'Hidden')).toBe(false);
    const archived = await t.models.Product.findOne({ where: { title: 'Hidden' } });
    expect((await request(t.app).get(`${API}/products/${archived.id}`)).status).toBe(404);
  });

  it('GET /products/:id returns the DTO; unknown / invalid id -> 404 / 400', async () => {
    const p = await t.models.Product.findOne({ where: { title: 'Item 03' } });
    const res = await request(t.app).get(`${API}/products/${p.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: p.id,
      title: 'Item 03',
      description: null,
      priceCents: 1300,
      stock: 10,
      status: 'ACTIVE',
      category: { id: catA.id, name: 'Alpha' },
      seller: { id: seller.id, shopName: seller.shopName },
      createdAt: '2026-01-04T00:00:00.000Z',
    });
    expect((await request(t.app).get(`${API}/products/999999`)).status).toBe(404);
    expect((await request(t.app).get(`${API}/products/abc`)).status).toBe(400);
  });

  it('GET /categories lists categories with the count of ACTIVE products', async () => {
    const res = await request(t.app).get(`${API}/categories`);
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.items.map((c) => [c.name, c.productCount]));
    expect(byName).toEqual({ Alpha: 12, Beta: 13 }); // the archived one is not counted
    expect(Object.keys(res.body.items[0]).sort()).toEqual(['id', 'name', 'productCount']);
  });
});

describe('seller products', () => {
  let t;
  let sellerA;
  let sellerB;
  let agentA;
  let agentB;
  let cat;
  beforeAll(async () => {
    t = await createTestApp();
    sellerA = await createUser(t.models, 'SELLER');
    sellerB = await createUser(t.models, 'SELLER');
    agentA = await loginAs(t.app, sellerA);
    agentB = await loginAs(t.app, sellerB);
    cat = await createCategory(t.models);
  });
  afterAll(() => t.close());

  const body = () => ({
    title: 'Lamp',
    description: 'Nice',
    priceCents: 12999,
    stock: 8,
    categoryId: cat.id,
  });

  it('creates a product owned by the caller (sellerId comes from the session)', async () => {
    const res = await agentA.post(`${API}/seller/products`).send(body());
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      title: 'Lamp',
      priceCents: 12999,
      stock: 8,
      status: 'ACTIVE',
    });
    expect(res.body.seller.id).toBe(sellerA.id);
    expect(res.body.category.id).toBe(cat.id);

    const spoof = await agentA
      .post(`${API}/seller/products`)
      .send({ ...body(), sellerId: sellerB.id });
    expect(spoof.status).toBe(400);
  });

  it('validates input; unknown category -> 404', async () => {
    const bads = [
      { ...body(), priceCents: 1.5 },
      { ...body(), priceCents: -1 },
      { ...body(), stock: -1 },
      { ...body(), title: '' },
      { ...body(), status: 'ARCHIVED' },
      { title: 'x' },
    ];
    for (const b of bads) {
      expect((await agentA.post(`${API}/seller/products`).send(b)).status, JSON.stringify(b)).toBe(
        400,
      );
    }
    const res = await agentA.post(`${API}/seller/products`).send({ ...body(), categoryId: 99999 });
    expect(res.status).toBe(404);
  });

  it('PATCH updates fields and status; empty / unknown fields -> 400', async () => {
    const { body: p } = await agentA.post(`${API}/seller/products`).send(body());
    const res = await agentA
      .patch(`${API}/seller/products/${p.id}`)
      .send({ priceCents: 500, stock: 3 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ priceCents: 500, stock: 3, title: 'Lamp' });
    expect((await agentA.patch(`${API}/seller/products/${p.id}`).send({})).status).toBe(400);
    expect(
      (await agentA.patch(`${API}/seller/products/${p.id}`).send({ sellerId: 1 })).status,
    ).toBe(400);
    const arch = await agentA.patch(`${API}/seller/products/${p.id}`).send({ status: 'ARCHIVED' });
    expect(arch.body.status).toBe('ARCHIVED');
    const cleared = await agentA
      .patch(`${API}/seller/products/${p.id}`)
      .send({ description: null, categoryId: cat.id });
    expect(cleared.body.description).toBeNull();
    expect(
      (await agentA.patch(`${API}/seller/products/${p.id}`).send({ categoryId: 99999 })).status,
    ).toBe(404);
  });

  it('DELETE archives (204, idempotent) and keeps the row', async () => {
    const { body: p } = await agentA.post(`${API}/seller/products`).send(body());
    expect((await agentA.delete(`${API}/seller/products/${p.id}`)).status).toBe(204);
    expect((await agentA.delete(`${API}/seller/products/${p.id}`)).status).toBe(204);
    expect((await t.models.Product.findByPk(p.id)).status).toBe('ARCHIVED');
    expect((await request(t.app).get(`${API}/products/${p.id}`)).status).toBe(404);
  });

  it('lists own products incl. ARCHIVED with a status filter', async () => {
    const fresh = await createUser(t.models, 'SELLER');
    const agent = await loginAs(t.app, fresh);
    const a = (await agent.post(`${API}/seller/products`).send(body())).body;
    await agent.post(`${API}/seller/products`).send(body());
    await agent.delete(`${API}/seller/products/${a.id}`);
    const all = await agent.get(`${API}/seller/products`);
    expect(all.body.total).toBe(2);
    expect(
      (await agent.get(`${API}/seller/products?status=ARCHIVED`)).body.items.map((p) => p.id),
    ).toEqual([a.id]);
    expect((await agent.get(`${API}/seller/products?status=ACTIVE`)).body.total).toBe(1);
    expect((await agent.get(`${API}/seller/products?status=NOPE`)).status).toBe(400);
  });

  it('I-CA-04: GET /seller/products/:id returns ARCHIVED to the owner; anon 401, customer 403', async () => {
    const { body: p } = await agentA.post(`${API}/seller/products`).send(body());
    await agentA.delete(`${API}/seller/products/${p.id}`);
    const own = await agentA.get(`${API}/seller/products/${p.id}`);
    expect(own.status).toBe(200);
    expect(own.body.status).toBe('ARCHIVED');
    expect((await request(t.app).get(`${API}/products/${p.id}`)).status).toBe(404);

    expect((await request(t.app).get(`${API}/seller/products/${p.id}`)).status).toBe(401);
    const customer = await loginAs(t.app, await createUser(t.models, 'CUSTOMER'));
    expect((await customer.get(`${API}/seller/products/${p.id}`)).status).toBe(403);
    expect((await customer.get(`${API}/seller/products`)).status).toBe(403);
    expect((await customer.post(`${API}/seller/products`).send(body())).status).toBe(403);
  });

  it("I-PE-02: seller B cannot read, modify or archive seller A's product (404)", async () => {
    const { body: p } = await agentA.post(`${API}/seller/products`).send(body());
    expect((await agentB.get(`${API}/seller/products/${p.id}`)).status).toBe(404);
    expect(
      (await agentB.patch(`${API}/seller/products/${p.id}`).send({ priceCents: 1 })).status,
    ).toBe(404);
    expect((await agentB.delete(`${API}/seller/products/${p.id}`)).status).toBe(404);
    const untouched = await t.models.Product.findByPk(p.id);
    expect(untouched).toMatchObject({ priceCents: 12999, status: 'ACTIVE' });
    // and B's own list does not contain it
    const listB = await agentB.get(`${API}/seller/products`);
    expect(listB.body.items.some((x) => x.id === p.id)).toBe(false);
  });
});

describe('admin categories', () => {
  let t;
  let admin;
  beforeAll(async () => {
    t = await createTestApp();
    admin = await loginAs(t.app, await createUser(t.models, 'ADMIN'));
  });
  afterAll(() => t.close());

  it('requires ADMIN (anon 401, customer/seller 403)', async () => {
    expect((await request(t.app).get(`${API}/admin/categories`)).status).toBe(401);
    for (const role of ['CUSTOMER', 'SELLER']) {
      const agent = await loginAs(t.app, await createUser(t.models, role));
      expect((await agent.get(`${API}/admin/categories`)).status).toBe(403);
      expect((await agent.post(`${API}/admin/categories`).send({ name: 'X' })).status).toBe(403);
    }
  });

  it('create / duplicate / rename / delete', async () => {
    const created = await admin.post(`${API}/admin/categories`).send({ name: 'Garden' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ id: expect.any(Number), name: 'Garden' });

    const dup = await admin.post(`${API}/admin/categories`).send({ name: 'Garden' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CONFLICT');
    expect((await admin.post(`${API}/admin/categories`).send({ name: '' })).status).toBe(400);

    const other = (await admin.post(`${API}/admin/categories`).send({ name: 'Tools' })).body;
    expect(
      (await admin.patch(`${API}/admin/categories/${other.id}`).send({ name: 'Garden' })).status,
    ).toBe(409);
    const renamed = await admin
      .patch(`${API}/admin/categories/${other.id}`)
      .send({ name: 'Hardware' });
    expect(renamed.body.name).toBe('Hardware');
    // renaming to its own name is fine
    expect(
      (await admin.patch(`${API}/admin/categories/${other.id}`).send({ name: 'Hardware' })).status,
    ).toBe(200);
    expect((await admin.patch(`${API}/admin/categories/9999`).send({ name: 'Z' })).status).toBe(
      404,
    );

    expect((await admin.delete(`${API}/admin/categories/${other.id}`)).status).toBe(204);
    expect((await admin.delete(`${API}/admin/categories/${other.id}`)).status).toBe(404);
  });

  it('DELETE -> 409 when the category has products (even archived); list shows total counts', async () => {
    const cat = (await admin.post(`${API}/admin/categories`).send({ name: 'Busy' })).body;
    await createProduct(t.models, { categoryId: cat.id, status: 'ARCHIVED' });
    const res = await admin.delete(`${API}/admin/categories/${cat.id}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    const list = await admin.get(`${API}/admin/categories`);
    expect(list.body.items.find((c) => c.id === cat.id).productCount).toBe(1);
    // the public list only counts ACTIVE ones
    const pub = await request(t.app).get(`${API}/categories`);
    expect(pub.body.items.find((c) => c.id === cat.id).productCount).toBe(0);
  });
});
