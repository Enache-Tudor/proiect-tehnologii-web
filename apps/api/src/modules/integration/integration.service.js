import { Op, fn, col } from 'sequelize';
import { AppError, conflict, notFound } from '../../lib/errors.js';
import { computeBackoffMs } from '../../lib/backoff.js';
import { offsetOf, paginated } from '../../lib/pagination.js';
import { checkTransition } from '../orders/stateMachine.js';

export const OPERATION_STATUSES = ['PENDING', 'IN_PROGRESS', 'SUCCEEDED', 'FAILED', 'SKIPPED'];

const EVENT_TO_STATUS = {
  CONFIRMED: 'CONFIRMED',
  SHIPPED: 'SHIPPED',
  DELIVERED: 'DELIVERED',
  REJECTED: 'FAILED',
};

const clip = (text) => String(text ?? '').slice(0, 500);

// EXT: persistent outbox + processing + inbound callbacks.
// `getOrders` is a thunk because ordersService itself depends on `enqueuePlaceOrder`.
export function createIntegrationService({
  models,
  db,
  config,
  supplierClient,
  getOrders,
  logger,
}) {
  const { ExternalOperation, Order, OrderItem, InboundEvent } = models;

  // ---------------------------------------------------------------- outbox

  // The key is deterministic and UNIQUE, so one order can never queue two PLACE_ORDER operations.
  function enqueuePlaceOrder(orderId, { transaction, now = new Date() } = {}) {
    return ExternalOperation.create(
      {
        orderId,
        type: 'PLACE_ORDER',
        idempotencyKey: `place-order-${orderId}`,
        status: 'PENDING',
        attempts: 0,
        nextRetryAt: now,
      },
      { transaction },
    );
  }

  // Step 1: claim. Cancelled orders are skipped here, so no request is ever sent for them.
  async function claim(opId) {
    return db.withTransaction(async (transaction) => {
      const op = await ExternalOperation.findByPk(opId, { transaction });
      if (!op || op.status !== 'PENDING') return { outcome: 'NOT_PENDING' };

      const order = await Order.findByPk(op.orderId, { transaction });
      if (!order || order.status !== 'CREATED') {
        await op.update(
          { status: 'SKIPPED', lastError: `order is ${order?.status ?? 'missing'}` },
          { transaction },
        );
        return { outcome: 'SKIPPED' };
      }

      const [n] = await ExternalOperation.update(
        { status: 'IN_PROGRESS', attempts: op.attempts + 1 },
        { where: { id: opId, status: 'PENDING' }, transaction },
      );
      if (n !== 1) return { outcome: 'NOT_PENDING' };

      const lines = await OrderItem.findAll({
        where: { orderId: order.id },
        order: [['id', 'ASC']],
        transaction,
      });
      return {
        outcome: 'CLAIMED',
        orderId: order.id,
        idempotencyKey: op.idempotencyKey,
        attempts: op.attempts + 1,
        items: lines.map((l) => ({ sku: `P-${l.productId}`, qty: l.qty })),
      };
    });
  }

  async function onSuccess(opId, orderId, { supplierOrderId, status }) {
    return db.withTransaction(async (transaction) => {
      const [n] = await ExternalOperation.update(
        {
          status: 'SUCCEEDED',
          externalRef: supplierOrderId,
          lastError: null,
          lastStatusCode: status,
        },
        { where: { id: opId, status: 'IN_PROGRESS' }, transaction },
      );
      if (n !== 1) return { outcome: 'STALE' };

      const order = await Order.findByPk(orderId, { transaction });
      if (order.status === 'CREATED') {
        await Order.update({ supplierOrderId }, { where: { id: orderId }, transaction });
        await getOrders().transition(orderId, 'AWAITING_SUPPLIER', {
          actorType: 'SYSTEM',
          transaction,
        });
      } else {
        // Cancelled while the call was in flight. Known limitation: we do not tell the supplier.
        logger.warn('supplier accepted an order that is no longer CREATED', {
          orderId,
          status: order.status,
        });
      }
      return { outcome: 'SUCCEEDED' };
    });
  }

  async function onFailure(opId, orderId, err, attempts, now) {
    const { maxAttempts, baseDelayMs, maxDelayMs } = config.supplier;
    const retryable = err.retryable !== false && attempts < maxAttempts;
    const lastError = clip(err.message);
    const lastStatusCode = err.status ?? null;

    if (retryable) {
      const delay = computeBackoffMs(attempts, {
        baseDelayMs,
        maxDelayMs,
        retryAfterMs: err.retryAfterMs,
      });
      const [n] = await db.withTransaction((transaction) =>
        ExternalOperation.update(
          {
            status: 'PENDING',
            nextRetryAt: new Date(now.getTime() + delay),
            lastError,
            lastStatusCode,
          },
          { where: { id: opId, status: 'IN_PROGRESS' }, transaction },
        ),
      );
      return { outcome: n === 1 ? 'RETRY' : 'STALE' };
    }

    return db.withTransaction(async (transaction) => {
      const [n] = await ExternalOperation.update(
        { status: 'FAILED', lastError, lastStatusCode },
        { where: { id: opId, status: 'IN_PROGRESS' }, transaction },
      );
      if (n !== 1) return { outcome: 'STALE' };
      const order = await Order.findByPk(orderId, { transaction });
      if (order.status === 'CREATED') {
        // releases the reserved stock
        await getOrders().transition(orderId, 'FAILED', {
          actorType: 'SYSTEM',
          reason: clip(`supplier integration failed: ${lastError}`),
          transaction,
        });
      }
      return { outcome: 'FAILED' };
    });
  }

  async function processOperation(opId, { now = new Date() } = {}) {
    const claimed = await claim(opId);
    if (claimed.outcome !== 'CLAIMED') return { opId, outcome: claimed.outcome };

    // The external call happens OUTSIDE any transaction.
    let result;
    try {
      result = await supplierClient.placeOrder({
        idempotencyKey: claimed.idempotencyKey,
        orderRef: String(claimed.orderId),
        items: claimed.items,
        callbackUrl: `${config.publicBaseUrl}/api/v1/integrations/supplier/callbacks`,
      });
    } catch (err) {
      const outcome = await onFailure(opId, claimed.orderId, err, claimed.attempts, now);
      return { opId, ...outcome };
    }
    return { opId, ...(await onSuccess(opId, claimed.orderId, result)) };
  }

  async function processDueOperations({ now = new Date(), limit = 20 } = {}) {
    const due = await ExternalOperation.findAll({
      where: { status: 'PENDING', nextRetryAt: { [Op.lte]: now } },
      order: [
        ['nextRetryAt', 'ASC'],
        ['id', 'ASC'],
      ],
      limit,
    });
    const results = [];
    for (const op of due) {
      try {
        results.push(await processOperation(op.id, { now }));
      } catch (err) {
        logger.error('operation processing crashed', { opId: op.id, error: err.message });
        results.push({ opId: op.id, outcome: 'ERROR' });
      }
    }
    return results;
  }

  // The process died mid-call: put the operation back. Re-sending is safe (idempotency key).
  async function recoverStale({ now = new Date() } = {}) {
    const cutoff = new Date(now.getTime() - config.supplier.leaseMs);
    const [count] = await db.withTransaction((transaction) =>
      ExternalOperation.update(
        { status: 'PENDING', nextRetryAt: now },
        { where: { status: 'IN_PROGRESS', updatedAt: { [Op.lt]: cutoff } }, transaction },
      ),
    );
    return count;
  }

  async function retryNow(opId, { now = new Date() } = {}) {
    return db.withTransaction(async (transaction) => {
      const op = await ExternalOperation.findByPk(opId, { transaction });
      if (!op) throw notFound('Operation not found');
      if (op.status !== 'PENDING') {
        throw conflict('CONFLICT', `Only PENDING operations can be retried (is ${op.status})`);
      }
      await op.update({ nextRetryAt: now }, { transaction });
      return op;
    });
  }

  async function listOperations({ status, orderId, page, pageSize }) {
    const where = {};
    if (status) where.status = status;
    if (orderId) where.orderId = orderId;
    const { rows, count } = await ExternalOperation.findAndCountAll({
      where,
      order: [
        ['updatedAt', 'DESC'],
        ['id', 'DESC'],
      ],
      limit: pageSize,
      offset: offsetOf({ page, pageSize }),
    });
    return paginated(rows, { page, pageSize, total: count });
  }

  async function stats({ now = new Date() } = {}) {
    const grouped = await ExternalOperation.findAll({
      attributes: ['status', [fn('COUNT', col('id')), 'n']],
      group: ['status'],
      raw: true,
    });
    const byStatus = Object.fromEntries(OPERATION_STATUSES.map((s) => [s, 0]));
    for (const row of grouped) byStatus[row.status] = Number(row.n);
    const avg = await ExternalOperation.findOne({
      attributes: [[fn('AVG', col('attempts')), 'avg']],
      raw: true,
    });
    const failedLast24h = await ExternalOperation.count({
      where: { status: 'FAILED', updatedAt: { [Op.gte]: new Date(now.getTime() - 86_400_000) } },
    });
    return { byStatus, avgAttempts: Math.round(Number(avg?.avg ?? 0) * 100) / 100, failedLast24h };
  }

  // ------------------------------------------------------- inbound callbacks

  // Returns { duplicate, outcome }. Throws 409 ORDER_NOT_READY (nothing stored) when the
  // supplier's callback overtakes our own handling of its 202 response.
  async function handleCallback(event) {
    try {
      return await applyCallback(event);
    } catch (err) {
      // two requests with the same eventId racing across processes: the loser is a duplicate
      if (err.name === 'SequelizeUniqueConstraintError') {
        const saved = await InboundEvent.findOne({ where: { eventId: event.eventId } });
        if (saved) return { duplicate: true, outcome: saved.outcome };
      }
      throw err;
    }
  }

  function applyCallback(event) {
    const target = EVENT_TO_STATUS[event.type];
    return db.withTransaction(async (transaction) => {
      const saved = await InboundEvent.findOne({ where: { eventId: event.eventId }, transaction });
      if (saved) return { duplicate: true, outcome: saved.outcome };

      const orderId = /^\d{1,15}$/.test(event.orderRef) ? Number(event.orderRef) : null;
      const order = orderId ? await Order.findByPk(orderId, { transaction }) : null;

      let outcome;
      if (!order) {
        outcome = 'UNKNOWN_ORDER';
      } else if (order.supplierOrderId && order.supplierOrderId !== event.supplierOrderId) {
        outcome = 'MISMATCHED_REFERENCE';
      } else if (order.status === 'CREATED') {
        throw new AppError(409, 'ORDER_NOT_READY', 'Order is not ready for supplier events yet');
      } else if (order.status === target) {
        outcome = 'ALREADY_APPLIED';
      } else if (!checkTransition(order.status, target, 'SUPPLIER').ok) {
        outcome = 'IGNORED_INVALID_TRANSITION';
      } else {
        await getOrders().transition(order.id, target, {
          actorType: 'SUPPLIER',
          reason: `supplier event ${event.eventId}`,
          transaction,
        });
        outcome = 'APPLIED';
      }

      await InboundEvent.create(
        {
          eventId: event.eventId,
          orderId: order?.id ?? null,
          type: event.type,
          outcome,
          payload: JSON.stringify(event),
        },
        { transaction },
      );
      return { duplicate: false, outcome };
    });
  }

  return {
    enqueuePlaceOrder,
    processOperation,
    processDueOperations,
    recoverStale,
    retryNow,
    listOperations,
    stats,
    handleCallback,
  };
}
