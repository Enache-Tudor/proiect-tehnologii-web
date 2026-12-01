import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestApp } from '../helpers/testApp.js';
import { addToCart, createOrderRow, createProduct, createUser } from '../helpers/fixtures.js';
import { toAppError } from '../../src/middleware/errorHandler.js';
import { allTransitionPairs } from '../../src/modules/orders/stateMachine.js';

// Sequelize wraps trigger aborts as generic errors; the SQLite message lives in `parent`.
async function expectAbort(promise, pattern) {
  const err = await promise.then(
    () => null,
    (e) => e,
  );
  expect(err, 'expected the statement to be rejected').not.toBeNull();
  expect(`${err.message} ${err.parent?.message ?? ''}`).toMatch(pattern);
}

describe('DB triggers', () => {
  let t;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('rejects negative stock (update) and negative price (insert) [I-CO-06]', async () => {
    const p = await createProduct(t.models);
    await expectAbort(
      t.models.Product.update({ stock: -1 }, { where: { id: p.id } }),
      /CHECK_FAILED:products/,
    );
    await expectAbort(createProduct(t.models, { priceCents: -5 }), /CHECK_FAILED/);
    await expectAbort(createProduct(t.models, { status: 'WEIRD' }), /CHECK_FAILED/);
  });

  it('rejects qty <= 0 on cart items and invalid roles', async () => {
    const u = await createUser(t.models);
    const p = await createProduct(t.models);
    await expectAbort(addToCart(t.models, u.id, p.id, 0), /CHECK_FAILED:qty/);
    await expectAbort(createUser(t.models, 'HACKER'), /CHECK_FAILED:role/);
  });

  it('enforces the order state graph on UPDATE (same graph as stateMachine.js) [S-08]', async () => {
    const delivered = await createOrderRow(t.models, { status: 'DELIVERED' });
    await expectAbort(
      t.models.Order.update({ status: 'CREATED' }, { where: { id: delivered.id } }),
      /INVALID_TRANSITION/,
    );

    const o = await createOrderRow(t.models, { status: 'CREATED' });
    await expectAbort(
      t.models.Order.update({ status: 'SHIPPED' }, { where: { id: o.id } }),
      /INVALID_TRANSITION/,
    );
    await t.models.Order.update({ status: 'AWAITING_SUPPLIER' }, { where: { id: o.id } });
    // a non-status update on a terminal order is still allowed
    await t.models.Order.update({ supplierOrderId: 'SUP-1' }, { where: { id: delivered.id } });
    expect(allTransitionPairs()).toContain('CREATED>AWAITING_SUPPLIER');
  });

  it('rejects unknown order status on insert', async () => {
    await expectAbort(createOrderRow(t.models, { status: 'LOST' }), /CHECK_FAILED/);
  });

  it('order_status_history and inbound_events are append-only', async () => {
    const o = await createOrderRow(t.models);
    const h = await t.models.OrderStatusHistory.create({
      orderId: o.id,
      fromStatus: null,
      toStatus: 'CREATED',
      actorType: 'CUSTOMER',
    });
    await expectAbort(h.update({ reason: 'edit' }), /append_only/);
    await expectAbort(h.destroy(), /append_only/);
    const e = await t.models.InboundEvent.create({
      eventId: 'evt-1',
      type: 'CONFIRMED',
      outcome: 'APPLIED',
    });
    await expectAbort(e.update({ outcome: 'X' }), /append_only/);
  });

  it('recreating the schema constraints is idempotent', async () => {
    const { applyConstraints } = await import('../../src/db/constraints.js');
    await expect(applyConstraints(t.db.sequelize)).resolves.toBeUndefined();
  });

  it('errorHandler maps trigger messages to 409 codes', async () => {
    const p = await createProduct(t.models);
    const err = await t.models.Product.update({ stock: -1 }, { where: { id: p.id } }).catch(
      (e) => e,
    );
    expect(toAppError(err)).toMatchObject({ status: 409, code: 'CONSTRAINT_VIOLATION' });
    const o = await createOrderRow(t.models, { status: 'FAILED' });
    const err2 = await t.models.Order.update({ status: 'CREATED' }, { where: { id: o.id } }).catch(
      (e) => e,
    );
    expect(toAppError(err2)).toMatchObject({ status: 409, code: 'INVALID_TRANSITION' });
  });
});

describe('withTransaction', () => {
  let t;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('serializes concurrent write transactions and composes with an outer one', async () => {
    const p = await createProduct(t.models, { stock: 0 });
    await Promise.all(
      Array.from({ length: 20 }, () =>
        t.db.withTransaction(async (tx) => {
          const fresh = await t.models.Product.findByPk(p.id, { transaction: tx });
          await t.db.withTransaction(
            (inner) => fresh.update({ stock: fresh.stock + 1 }, { transaction: inner }),
            tx,
          );
        }),
      ),
    );
    expect((await t.models.Product.findByPk(p.id)).stock).toBe(20);
  });

  it('rolls back on error and keeps the queue alive', async () => {
    const p = await createProduct(t.models, { stock: 5 });
    await expect(
      t.db.withTransaction(async (tx) => {
        await t.models.Product.update({ stock: 1 }, { where: { id: p.id }, transaction: tx });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect((await t.models.Product.findByPk(p.id)).stock).toBe(5);
    await expect(t.db.withTransaction(async () => 'still works')).resolves.toBe('still works');
  });
});
