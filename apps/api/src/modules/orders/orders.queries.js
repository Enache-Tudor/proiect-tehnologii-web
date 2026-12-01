import { Op, literal } from 'sequelize';
import { offsetOf, paginated } from '../../lib/pagination.js';
import { notFound } from '../../lib/errors.js';

// Read side of orders: lists for customer / admin / seller. Writes live in orders.service.js.
export function createOrdersQueries({ models, orders }) {
  const { Order, OrderItem, ExternalOperation, InboundEvent } = models;

  const sortOf = (sort) =>
    sort === 'oldest'
      ? [
          ['createdAt', 'ASC'],
          ['id', 'ASC'],
        ]
      : [
          ['createdAt', 'DESC'],
          ['id', 'DESC'],
        ];

  // Loads the page first, then the lines of exactly those orders (no join duplication with LIMIT).
  async function page(where, { sort, page: p, pageSize }, { replacements, sellerId } = {}) {
    const { rows, count } = await Order.findAndCountAll({
      where,
      order: sortOf(sort),
      limit: pageSize,
      offset: offsetOf({ page: p, pageSize }),
      replacements,
    });
    const lines = rows.length
      ? await OrderItem.findAll({
          where: { orderId: rows.map((o) => o.id), ...(sellerId ? { sellerId } : {}) },
          order: [['id', 'ASC']],
        })
      : [];
    const byOrder = new Map();
    for (const line of lines) {
      if (!byOrder.has(line.orderId)) byOrder.set(line.orderId, []);
      byOrder.get(line.orderId).push(line);
    }
    return paginated(
      rows.map((order) => ({ order, items: byOrder.get(order.id) ?? [] })),
      { page: p, pageSize, total: count },
    );
  }

  const listForCustomer = (customerId, q) =>
    page({ customerId, ...(q.status ? { status: q.status } : {}) }, q);

  function listForAdmin(q) {
    const where = {};
    if (q.status) where.status = q.status;
    if (q.customerId) where.customerId = q.customerId;
    if (q.from || q.to) {
      where.createdAt = {
        ...(q.from ? { [Op.gte]: q.from } : {}),
        ...(q.to ? { [Op.lte]: q.to } : {}),
      };
    }
    return page(where, q);
  }

  // Orders that contain at least one of the seller's products; only the seller's lines are loaded.
  function listForSeller(sellerId, q) {
    const and = [
      literal('"Order"."id" IN (SELECT order_id FROM order_items WHERE seller_id = :sellerId)'),
    ];
    if (q.status) and.push({ status: q.status });
    return page(
      { [Op.and]: and },
      { ...q, sort: 'newest' },
      { replacements: { sellerId }, sellerId },
    );
  }

  async function getForCustomer(customerId, id) {
    const order = await orders.loadDetail(id, { customerId });
    if (!order) throw notFound('Order not found');
    return order;
  }

  async function getForAdmin(id) {
    const order = await orders.loadDetail(id);
    if (!order) throw notFound('Order not found');
    const [operations, inboundEvents] = await Promise.all([
      ExternalOperation.findAll({ where: { orderId: id }, order: [['id', 'ASC']] }),
      InboundEvent.findAll({ where: { orderId: id }, order: [['id', 'ASC']] }),
    ]);
    return { order, operations, inboundEvents };
  }

  return { listForCustomer, listForAdmin, listForSeller, getForCustomer, getForAdmin };
}
