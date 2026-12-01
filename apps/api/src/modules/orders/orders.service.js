import { AppError, conflict } from '../../lib/errors.js';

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

  function loadDetail(id, transaction) {
    return Order.findByPk(id, { include: detailInclude, order: detailOrder, transaction });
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

  return { checkout, loadDetail };
}
