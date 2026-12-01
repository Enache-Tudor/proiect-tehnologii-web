import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { createTestApp } from '../helpers/testApp.js';
import { createCategory, createProduct, createUser } from '../helpers/fixtures.js';
import { loginAs } from '../helpers/auth.js';
import { confirm, placeOrder, supplier, system } from '../helpers/orders.js';

const API = '/api/v1';

describe('STA — order state machine over HTTP', () => {
  let t;
  let seller;
  let category;
  let admin;
  beforeAll(async () => {
    t = await createTestApp();
    seller = await createUser(t.models, 'SELLER');
    category = await createCategory(t.models);
    admin = await loginAs(t.app, await createUser(t.models, 'ADMIN'));
  });
  afterAll(() => t.close());

  const product = (o = {}) =>
    createProduct(t.models, { sellerId: seller.id, categoryId: category.id, ...o });
  const stockOf = async (p) => (await t.models.Product.findByPk(p.id)).stock;
  const historyCount = (id) => t.models.OrderStatusHistory.count({ where: { orderId: id } });
  const adminMove = (id, to, reason = 'admin action') =>
    admin.post(`${API}/admin/orders/${id}/transitions`).send({ to, reason });

  it('S-01: customer cancels a CREATED order -> CANCELLED, stock restored, history +1', async () => {
    const p = await product({ stock: 10 });
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 4 }] });
    expect(await stockOf(p)).toBe(6);

    const res = await agent
      .post(`${API}/orders/${order.id}/cancel`)
      .send({ reason: 'changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(true);
    expect(res.body.order).toMatchObject({
      status: 'CANCELLED',
      isTerminal: true,
      allowedTransitions: [],
    });
    expect(await stockOf(p)).toBe(10);
    expect(await historyCount(order.id)).toBe(2);
    expect(res.body.order.history.at(-1)).toMatchObject({
      fromStatus: 'CREATED',
      toStatus: 'CANCELLED',
      actorType: 'CUSTOMER',
      reason: 'changed my mind',
    });
  });

  it('S-01b: cancel with no body works; also allowed from AWAITING_SUPPLIER (stock restored)', async () => {
    const p = await product({ stock: 5 });
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 2 }] });
    await system(t, order.id, 'AWAITING_SUPPLIER');
    const res = await agent.post(`${API}/orders/${order.id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('CANCELLED');
    expect(await stockOf(p)).toBe(5);
    expect((await agent.post(`${API}/orders/${order.id}/cancel`).send({ reason: '' })).status).toBe(
      400,
    );
  });

  it('S-02: repeated cancel -> 200 changed:false, stock restored once, history unchanged', async () => {
    const p = await product({ stock: 10 });
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 3 }] });
    await agent.post(`${API}/orders/${order.id}/cancel`).send({});
    expect(await stockOf(p)).toBe(10);
    const before = await historyCount(order.id);

    const again = await agent.post(`${API}/orders/${order.id}/cancel`).send({});
    expect(again.status).toBe(200);
    expect(again.body.changed).toBe(false);
    expect(again.body.order.status).toBe('CANCELLED');
    expect(await stockOf(p)).toBe(10); // not 13
    expect(await historyCount(order.id)).toBe(before);
  });

  it('S-03: admin CONFIRMED -> SHIPPED -> DELIVERED; then CANCELLED -> 409 INVALID_TRANSITION', async () => {
    const p = await product({ stock: 10 });
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 2 }] });
    await confirm(t, order.id);

    const shipped = await adminMove(order.id, 'SHIPPED');
    expect(shipped.status).toBe(200);
    expect(shipped.body).toMatchObject({ changed: true, order: { status: 'SHIPPED' } });
    const delivered = await adminMove(order.id, 'DELIVERED');
    expect(delivered.body.order).toMatchObject({ status: 'DELIVERED', isTerminal: true });

    const cancel = await adminMove(order.id, 'CANCELLED');
    expect(cancel.status).toBe(409);
    expect(cancel.body.error.code).toBe('INVALID_TRANSITION');
    expect(await stockOf(p)).toBe(8); // delivered orders keep their stock consumed
    expect((await t.models.Order.findByPk(order.id)).status).toBe('DELIVERED');
  });

  it('admin may cancel a CONFIRMED order (stock restored); repeating is a no-op', async () => {
    const p = await product({ stock: 10 });
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 5 }] });
    await confirm(t, order.id);
    const res = await adminMove(order.id, 'CANCELLED', 'customer called');
    expect(res.body.changed).toBe(true);
    expect(await stockOf(p)).toBe(10);
    const again = await adminMove(order.id, 'CANCELLED', 'customer called');
    expect(again.status).toBe(200);
    expect(again.body.changed).toBe(false);
    expect(await stockOf(p)).toBe(10);
  });

  it('S-04: admin CREATED -> AWAITING_SUPPLIER (SYSTEM only) -> 403 FORBIDDEN_TRANSITION', async () => {
    const { order } = await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    const res = await adminMove(order.id, 'AWAITING_SUPPLIER');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN_TRANSITION');
    expect((await t.models.Order.findByPk(order.id)).status).toBe('CREATED');
    // even when the order already IS in that state, an actor that could never get there is refused
    await system(t, order.id, 'AWAITING_SUPPLIER');
    expect((await adminMove(order.id, 'AWAITING_SUPPLIER')).status).toBe(403);
  });

  it('S-05: customer cannot cancel a CONFIRMED order (ADMIN only) -> 403; DELIVERED -> 409', async () => {
    const p = await product({ stock: 10 });
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });
    await confirm(t, order.id);
    const res = await agent.post(`${API}/orders/${order.id}/cancel`).send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN_TRANSITION');
    expect(await stockOf(p)).toBe(9);

    await supplier(t, order.id, 'SHIPPED');
    await supplier(t, order.id, 'DELIVERED');
    const late = await agent.post(`${API}/orders/${order.id}/cancel`).send({});
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('S-06: unknown target status -> 400; bad / missing reason -> 400; unknown order -> 404', async () => {
    const { order } = await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    const unknown = await adminMove(order.id, 'TELEPORTED');
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe('VALIDATION_ERROR');
    expect((await adminMove(order.id, 'CANCELLED', 'x')).status).toBe(400); // < 3 chars
    expect((await adminMove(order.id, 'CANCELLED', 'y'.repeat(501))).status).toBe(400);
    expect(
      (await admin.post(`${API}/admin/orders/${order.id}/transitions`).send({ to: 'CANCELLED' }))
        .status,
    ).toBe(400);
    expect((await adminMove(999999, 'CANCELLED')).status).toBe(404);
    expect((await t.models.Order.findByPk(order.id)).status).toBe('CREATED');
  });

  it('S-07: 10 simultaneous cancels -> exactly one changed:true, stock restored once', async () => {
    const p = await product({ stock: 10 });
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 6 }] });
    expect(await stockOf(p)).toBe(4);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => agent.post(`${API}/orders/${order.id}/cancel`).send({})),
    );
    const changed = results.filter((r) => r.status === 200 && r.body.changed === true);
    const noops = results.filter((r) => r.status === 200 && r.body.changed === false);
    const conflicts = results.filter((r) => r.status === 409);
    expect(changed).toHaveLength(1);
    expect(changed.length + noops.length + conflicts.length).toBe(10);
    expect(await stockOf(p)).toBe(10);
    expect(await historyCount(order.id)).toBe(2);
  });

  it('S-07b: a lost optimistic lock surfaces as 409 CONCURRENT_MODIFICATION and changes nothing', async () => {
    const p = await product({ stock: 10 });
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 2 }] });
    const spy = vi.spyOn(t.models.Order, 'update').mockResolvedValueOnce([0]);
    try {
      const res = await agent.post(`${API}/orders/${order.id}/cancel`).send({});
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('CONCURRENT_MODIFICATION');
    } finally {
      spy.mockRestore();
    }
    expect(await stockOf(p)).toBe(8);
    expect(await historyCount(order.id)).toBe(1);
    // and the order can still be cancelled afterwards
    expect((await agent.post(`${API}/orders/${order.id}/cancel`).send({})).body.changed).toBe(true);
  });

  it('S-08: the DB trigger rejects an illegal status change made behind the service', async () => {
    const p = await product({ stock: 3 });
    const { order } = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });
    await confirm(t, order.id);
    await supplier(t, order.id, 'SHIPPED');
    await supplier(t, order.id, 'DELIVERED');
    const err = await t.models.Order.update(
      { status: 'CREATED' },
      { where: { id: order.id } },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(`${err.message} ${err.parent?.message}`).toMatch(/INVALID_TRANSITION/);
    expect((await t.models.Order.findByPk(order.id)).status).toBe('DELIVERED');
  });

  it('S-09: allowedTransitions in the DTO matches who is asking', async () => {
    const p = await product({ stock: 10 });
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });
    await confirm(t, order.id);

    const asCustomer = await agent.get(`${API}/orders/${order.id}`);
    expect(asCustomer.body.allowedTransitions).toEqual([]); // customer cannot cancel CONFIRMED
    const asAdmin = await admin.get(`${API}/admin/orders/${order.id}`);
    expect(asAdmin.body.allowedTransitions).toEqual(['SHIPPED', 'CANCELLED']);
    const sellerAgent = await loginAs(t.app, seller);
    const asSeller = await sellerAgent.get(`${API}/seller/orders`);
    expect(asSeller.body.items.find((o) => o.id === order.id).allowedTransitions).toEqual([]);

    const created = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });
    expect(created.order.allowedTransitions).toEqual(['CANCELLED']);
    expect(
      (await admin.get(`${API}/admin/orders/${created.order.id}`)).body.allowedTransitions,
    ).toEqual(['CANCELLED']);
  });

  it('S-10: the history reconstructs the full path, in order, with the right actors', async () => {
    const p = await product({ stock: 10 });
    const { order, agent } = await placeOrder(t, { lines: [{ product: p, qty: 1 }] });
    await system(t, order.id, 'AWAITING_SUPPLIER');
    await supplier(t, order.id, 'CONFIRMED');
    await adminMove(order.id, 'SHIPPED', 'handed to courier');
    await adminMove(order.id, 'DELIVERED', 'delivered');

    const res = await agent.get(`${API}/orders/${order.id}`);
    const path = res.body.history.map((h) => [h.fromStatus, h.toStatus, h.actorType]);
    expect(path).toEqual([
      [null, 'CREATED', 'CUSTOMER'],
      ['CREATED', 'AWAITING_SUPPLIER', 'SYSTEM'],
      ['AWAITING_SUPPLIER', 'CONFIRMED', 'SUPPLIER'],
      ['CONFIRMED', 'SHIPPED', 'ADMIN'],
      ['SHIPPED', 'DELIVERED', 'ADMIN'],
    ]);
    expect(res.body.history[3].reason).toBe('handed to courier');
    const times = res.body.history.map((h) => h.at);
    expect(times).toEqual([...times].sort());
    const adminRow = await t.models.OrderStatusHistory.findOne({
      where: { orderId: order.id, toStatus: 'SHIPPED' },
    });
    expect(adminRow.actorId).not.toBeNull();
  });

  it('SYSTEM CREATED -> FAILED and supplier REJECTED both restore stock; version increments', async () => {
    const p = await product({ stock: 10 });
    const a = await placeOrder(t, { lines: [{ product: p, qty: 3 }] });
    await system(t, a.order.id, 'FAILED');
    expect(await stockOf(p)).toBe(10);

    const b = await placeOrder(t, { lines: [{ product: p, qty: 2 }] });
    await system(t, b.order.id, 'AWAITING_SUPPLIER');
    await supplier(t, b.order.id, 'FAILED');
    expect(await stockOf(p)).toBe(10);
    expect((await t.models.Order.findByPk(b.order.id)).version).toBe(2);
    // a repeated FAILED does not release again
    await supplier(t, b.order.id, 'FAILED');
    expect(await stockOf(p)).toBe(10);
  });

  it('a customer cannot repeat a transition they could never perform (403, not a silent no-op)', async () => {
    const { order } = await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    await confirm(t, order.id);
    const res = await t.ctx.services.orders
      .transition(order.id, 'CONFIRMED', { actorType: 'CUSTOMER' })
      .catch((e) => e);
    expect(res).toMatchObject({ status: 403, code: 'FORBIDDEN_TRANSITION' });
  });

  it('only admins reach /admin/orders/:id/transitions', async () => {
    const { order, agent } = await placeOrder(t, { lines: [{ product: await product(), qty: 1 }] });
    expect(
      (
        await agent
          .post(`${API}/admin/orders/${order.id}/transitions`)
          .send({ to: 'CANCELLED', reason: 'abc' })
      ).status,
    ).toBe(403);
    expect(
      (await request(t.app).post(`${API}/admin/orders/${order.id}/transitions`).send({})).status,
    ).toBe(401);
  });
});
