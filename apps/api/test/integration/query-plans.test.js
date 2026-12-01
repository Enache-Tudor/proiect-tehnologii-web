import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp } from '../helpers/testApp.js';
import { createCategory, createUser } from '../helpers/fixtures.js';

// Guards the EXPLAIN QUERY PLAN results documented in docs/capacity.md: the product listing must
// keep using its indexes (no full scans, no temp sort) as the table grows.
describe('product listing query plans', () => {
  let t;
  let captured;
  const plan = async (sql) =>
    (await t.db.sequelize.query(`EXPLAIN QUERY PLAN ${sql}`, { type: 'SELECT' }))
      .map((p) => p.detail)
      .join(' | ');

  async function sqlFor(filters) {
    captured = [];
    t.db.sequelize.options.logging = (sql) =>
      captured.push(sql.replace(/^Executing \(default\): /, ''));
    try {
      await t.ctx.services.catalog.listPublic({
        sort: 'newest',
        page: 1,
        pageSize: 20,
        ...filters,
      });
    } finally {
      t.db.sequelize.options.logging = false;
    }
    const [count, rows] = captured;
    return { count, rows };
  }

  beforeAll(async () => {
    t = await createTestApp();
    const seller = await createUser(t.models, 'SELLER');
    const cats = [
      await createCategory(t.models),
      await createCategory(t.models),
      await createCategory(t.models),
    ];
    const rows = Array.from({ length: 3000 }, (_, i) => ({
      sellerId: seller.id,
      categoryId: cats[i % 3].id,
      title: `Item ${i}`,
      priceCents: 100 + ((i * 7919) % 100_000),
      stock: i % 7,
      status: i % 20 === 0 ? 'ARCHIVED' : 'ACTIVE',
      createdAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000),
    }));
    await t.models.Product.bulkCreate(rows);
    await t.db.sequelize.query('ANALYZE');
  });
  afterAll(() => t.close());

  it('the COUNT is lean (no category/seller joins)', async () => {
    for (const filters of [{}, { categoryId: 1 }, { sort: 'price_asc' }]) {
      const { count } = await sqlFor(filters);
      expect(count).not.toMatch(/JOIN/i);
      expect(await plan(count)).toMatch(/INDEX/);
    }
  });

  const cases = [
    ['newest', {}, 'products_status_created_at'],
    [
      'category + price_asc',
      { categoryId: 1, sort: 'price_asc' },
      'products_status_category_id_price_cents',
    ],
    [
      'category + price_desc',
      { categoryId: 1, sort: 'price_desc' },
      'products_status_category_id_price_cents',
    ],
    ['price_asc without a category', { sort: 'price_asc' }, 'products_status_price_cents'],
    ['price_desc without a category', { sort: 'price_desc' }, 'products_status_price_cents'],
  ];
  for (const [name, filters, index] of cases) {
    it(`${name}: uses ${index}, no temp B-tree sort`, async () => {
      const { rows } = await sqlFor(filters);
      const p = await plan(rows);
      expect(p).toContain(`SEARCH Product USING INDEX ${index}`);
      expect(p).not.toMatch(/TEMP B-TREE/);
      expect(p).not.toMatch(/SCAN Product/);
    });
  }

  it('known and accepted: title_asc sorts, q does a LIKE scan (documented limitations)', async () => {
    const title = await plan((await sqlFor({ sort: 'title_asc' })).rows);
    expect(title).toMatch(/TEMP B-TREE/);
    const q = await plan((await sqlFor({ q: 'item' })).rows);
    expect(q).toContain('SEARCH Product USING INDEX'); // still narrowed by status first
  });

  it('price_desc keeps a stable order across pages (id is the tiebreaker)', async () => {
    const seen = [];
    for (let page = 1; page <= 4; page++) {
      const res = await t.ctx.services.catalog.listPublic({
        sort: 'price_desc',
        page,
        pageSize: 10,
      });
      seen.push(...res.items.map((p) => p.id));
    }
    expect(new Set(seen).size).toBe(40);
  });
});
