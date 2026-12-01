import { AppError, conflict, notFound } from '../../lib/errors.js';
import { STOCK_RELEASING_STATUSES, assertTransition, canActorEverReach } from './stateMachine.js';

export function createOrdersService({ models, db, stock, integration, cart }) {
  const { Order, OrderItem, OrderStatusHistory, Product, CartItem } = models;

  const detailInclude = [
    { model: OrderItem, as: 'items' },
    { model: OrderStatusHistory, as: 'history' },
  ];
  const detailOrder = [
    [{ model: OrderItem, as: 'items' }, 'id', 'ASC'],
    [{ model: OrderStatusHistory, as: 'history' }, 'id', 'ASC'],
  ];

  // `customerId` filters by owner inside the query: someone else's order is simply absent.
  function loadDetail(id, { transaction, customerId } = {}) {
    return Order.findOne({
      where: { id, ...(customerId ? { customerId } : {}) },
      include: detailInclude,
      order: detailOrder,
      transaction,
    });
  }

  const findByKey = (customerId, idempotencyKey, transaction) =>
    Order.findOne({ where: { customerId, idempotencyKey }, transaction });

  // Returns { order, created }. `created: false` means an idempotent replay.
  async function checkout(customerId, idempotencyKey) {
    const replay = await findByKey(customerId, idempotencyKey);
    if (replay) return { order: await loadDetail(replay.id), created: false };

    try {
      const id = await db.withTransaction(async (transaction) => {
        // Re-check under the write lock: a concurrent request with the same key may have won.
        const raced = await findByKey(customerId, idempotencyKey, transaction);
        if (raced) return { id: raced.id, created: false };

        const lines = await CartItem.findAll({
          where: { userId: customerId },
          order: [['productId', 'ASC']],
          transaction,
        });
        if (lines.length === 0) {
          throw new AppError(400, 'CART_EMPTY', 'Cart is empty');
        }

        const products = new Map(
          (
            await Product.findAll({
              where: { id: lines.map((l) => l.productId) },
              transaction,
            })
          ).map((p) => [p.id, p]),
        );

        const unavailable = lines.filter((l) => products.get(l.productId)?.status !== 'ACTIVE');
        if (unavailable.length) {
          throw conflict(
            'PRODUCT_UNAVAILABLE',
            `Product ${unavailable[0].productId} is not available`,
            unavailable.map((l) => ({ productId: l.productId })),
          );
        }

        // Reserve every line; collect all shortages so the client can highlight them at once.
        // Any shortage throws below, which rolls back the lines already reserved.
        const shortages = [];
        for (const line of lines) {
          const ok = await stock.reserve({ productId: line.productId, qty: line.qty }, transaction);
          if (!ok) {
            const current = await Product.findByPk(line.productId, { transaction });
            shortages.push({
              productId: line.productId,
              requested: line.qty,
              available: current?.stock ?? 0,
            });
          }
        }
        if (shortages.length) {
          throw conflict(
            'OUT_OF_STOCK',
            `Insufficient stock for product ${shortages[0].productId}`,
            shortages,
          );
        }

        const totalCents = lines.reduce(
          (sum, l) => sum + products.get(l.productId).priceCents * l.qty,
          0,
        );
        const order = await Order.create(
          { customerId, status: 'CREATED', totalCents, idempotencyKey, version: 0 },
          { transaction },
        );
        await OrderItem.bulkCreate(
          lines.map((l) => {
            const p = products.get(l.productId);
            return {
              orderId: order.id,
              productId: p.id,
              sellerId: p.sellerId,
              titleSnapshot: p.title,
              qty: l.qty,
              unitPriceCents: p.priceCents,
            };
          }),
          { transaction },
        );
        await OrderStatusHistory.create(
          {
            orderId: order.id,
            fromStatus: null,
            toStatus: 'CREATED',
            actorType: 'CUSTOMER',
            actorId: customerId,
          },
          { transaction },
        );
        await integration.enqueuePlaceOrder(order.id, { transaction });
        await cart.clear(customerId, transaction);
        return { id: order.id, created: true };
      });
      return { order: await loadDetail(id.id), created: id.created };
    } catch (err) {
      // Race between processes on UNIQUE(customer_id, idempotency_key): return the winner.
      if (err.name === 'SequelizeUniqueConstraintError') {
        const existing = await findByKey(customerId, idempotencyKey);
        if (existing) return { order: await loadDetail(existing.id), created: false };
      }
      throw err;
    }
  }

  // The only place that changes an order's status. Returns { order, changed }.
  async function transition(
    orderId,
    to,
    { actorType, actorId = null, reason = null, transaction } = {},
  ) {
    return db.withTransaction(async (tx) => {
      const order = await Order.findByPk(orderId, { transaction: tx });
      if (!order) throw notFound('Order not found');

      // Repeated request: already in the target state. Not an error, and no side effects
      // (no new history row, stock is NOT released a second time).
      if (order.status === to) {
        if (!canActorEverReach(to, actorType)) {
          throw new AppError(
            403,
            'FORBIDDEN_TRANSITION',
            `${actorType} may not move an order to ${to}`,
          );
        }
        return { order: await loadDetail(orderId, { transaction: tx }), changed: false };
      }

      assertTransition(order.status, to, actorType);

      // Optimistic lock: only the writer that still sees (status, version) wins.
      const from = order.status;
      const [n] = await Order.update(
        { status: to, version: order.version + 1 },
        { where: { id: orderId, status: from, version: order.version }, transaction: tx },
      );
      if (n !== 1) {
        throw conflict('CONCURRENT_MODIFICATION', 'Order was modified concurrently, retry');
      }
      await OrderStatusHistory.create(
        { orderId, fromStatus: from, toStatus: to, actorType, actorId, reason },
        { transaction: tx },
      );
      if (STOCK_RELEASING_STATUSES.includes(to)) await stock.releaseForOrder(orderId, tx);

      return { order: await loadDetail(orderId, { transaction: tx }), changed: true };
    }, transaction);
  }

  // Ownership is part of the lookup, so another customer's order is a 404 (existence not leaked).
  async function cancelByCustomer(customerId, orderId, reason) {
    return db.withTransaction(async (tx) => {
      const own = await Order.findOne({ where: { id: orderId, customerId }, transaction: tx });
      if (!own) throw notFound('Order not found');
      return transition(orderId, 'CANCELLED', {
        actorType: 'CUSTOMER',
        actorId: customerId,
        reason: reason ?? null,
        transaction: tx,
      });
    });
  }

  return { checkout, loadDetail, transition, cancelByCustomer };
}
