import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp } from '../helpers/testApp.js';
import { createOrderRow, createProduct } from '../helpers/fixtures.js';

describe('stockService', () => {
  let t;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  const stock = () => t.ctx.services.stock;

  it('reserve decrements only when ACTIVE and enough stock', async () => {
    const p = await createProduct(t.models, { stock: 5 });
    expect(await stock().reserve({ productId: p.id, qty: 5 })).toBe(true);
    expect((await p.reload()).stock).toBe(0);
    expect(await stock().reserve({ productId: p.id, qty: 1 })).toBe(false);

    const archived = await createProduct(t.models, { stock: 5, status: 'ARCHIVED' });
    expect(await stock().reserve({ productId: archived.id, qty: 1 })).toBe(false);
    expect((await archived.reload()).stock).toBe(5);
  });

  it('rejects non-integer / non-positive quantities (the value is interpolated into SQL)', async () => {
    const p = await createProduct(t.models, { stock: 5 });
    for (const qty of [0, -1, 1.5, NaN, '1; DROP TABLE products', Number.MAX_SAFE_INTEGER + 1]) {
      await expect(stock().reserve({ productId: p.id, qty })).rejects.toThrow(/Invalid quantity/);
    }
    expect((await p.reload()).stock).toBe(5);
  });

  it('releaseForOrder gives back every line', async () => {
    const p1 = await createProduct(t.models, { stock: 5 });
    const p2 = await createProduct(t.models, { stock: 0, status: 'ARCHIVED' });
    const order = await createOrderRow(t.models);
    await t.models.OrderItem.bulkCreate([
      {
        orderId: order.id,
        productId: p1.id,
        sellerId: p1.sellerId,
        titleSnapshot: 'a',
        qty: 3,
        unitPriceCents: 1,
      },
      {
        orderId: order.id,
        productId: p2.id,
        sellerId: p2.sellerId,
        titleSnapshot: 'b',
        qty: 2,
        unitPriceCents: 1,
      },
    ]);
    await t.db.withTransaction((tx) => stock().releaseForOrder(order.id, tx));
    expect((await p1.reload()).stock).toBe(8);
    expect((await p2.reload()).stock).toBe(2);
  });
});
