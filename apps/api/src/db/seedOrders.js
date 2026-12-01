import { TRANSITIONS } from '../modules/orders/stateMachine.js';

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;

// Final status distribution (120 orders). CANCELLED / FAILED are split by the state they left.
const PLAN = [
  ...Array(10).fill({ final: 'CREATED' }),
  ...Array(10).fill({ final: 'AWAITING_SUPPLIER' }),
  ...Array(15).fill({ final: 'CONFIRMED' }),
  ...Array(15).fill({ final: 'SHIPPED' }),
  ...Array(45).fill({ final: 'DELIVERED' }),
  ...Array(5).fill({ final: 'CANCELLED', via: 'CREATED' }),
  ...Array(5).fill({ final: 'CANCELLED', via: 'AWAITING_SUPPLIER' }),
  ...Array(5).fill({ final: 'CANCELLED', via: 'CONFIRMED' }),
  ...Array(5).fill({ final: 'FAILED', via: 'CREATED' }),
  ...Array(5).fill({ final: 'FAILED', via: 'AWAITING_SUPPLIER' }),
];

// Shortest valid path CREATED -> target over the real edges of the state machine.
export function pathTo(target) {
  const queue = [['CREATED']];
  while (queue.length) {
    const path = queue.shift();
    const last = path[path.length - 1];
    if (last === target) return path;
    for (const t of TRANSITIONS) if (t.from === last) queue.push([...path, t.to]);
  }
  throw new Error(`No path to ${target}`);
}

const edgeActor = (from, to) => TRANSITIONS.find((t) => t.from === from && t.to === to).actors[0];

export async function seedOrders({ db, faker, now, customers, admin, products }) {
  const { Order, OrderItem, OrderStatusHistory, ExternalOperation } = db.models;

  const specs = faker.helpers
    .shuffle(PLAN)
    .map((p) => ({
      ...p,
      createdAt: new Date(now.getTime() - faker.number.int({ min: 1, max: 120 }) * DAY_MS),
    }))
    .sort((a, b) => a.createdAt - b.createdAt); // ids grow with time

  await db.withTransaction(async (transaction) => {
    let n = 0;
    for (const spec of specs) {
      n += 1;
      const path = spec.via ? [...pathTo(spec.via), spec.final] : pathTo(spec.final);
      const customer = faker.helpers.arrayElement(customers);
      const lines = faker.helpers.arrayElements(products, { min: 1, max: 4 }).map((p) => ({
        product: p,
        qty: faker.number.int({ min: 1, max: 5 }),
      }));
      const accepted = path.includes('AWAITING_SUPPLIER');

      // history timestamps: strictly increasing, never in the future
      let at = spec.createdAt;
      const steps = [
        { from: null, to: 'CREATED', actorType: 'CUSTOMER', actorId: customer.id, at },
      ];
      for (let i = 1; i < path.length; i++) {
        const [from, to] = [path[i - 1], path[i]];
        at = new Date(
          Math.min(now.getTime(), at.getTime() + faker.number.int({ min: 1, max: 90 }) * MIN_MS),
        );
        const actorType = edgeActor(from, to);
        let reason = null;
        if (to === 'FAILED') {
          reason =
            from === 'CREATED'
              ? 'supplier unavailable after 4 attempts'
              : `supplier event evt-seed-${n}`;
        } else if (to === 'CANCELLED') {
          reason =
            actorType === 'ADMIN'
              ? 'cancelled by admin'
              : faker.helpers.maybe(() => 'changed my mind');
        }
        steps.push({
          from,
          to,
          actorType,
          reason: reason ?? null,
          actorId: actorType === 'CUSTOMER' ? customer.id : actorType === 'ADMIN' ? admin.id : null,
          at,
        });
      }

      const order = await Order.create(
        {
          customerId: customer.id,
          status: spec.final,
          totalCents: lines.reduce((s, l) => s + l.product.priceCents * l.qty, 0),
          idempotencyKey: `seed-order-${n}-${customer.id}`,
          version: path.length - 1,
          supplierOrderId: accepted ? `SUP-${n}` : null,
          createdAt: spec.createdAt,
          updatedAt: at,
        },
        { transaction, silent: true },
      );
      await OrderItem.bulkCreate(
        lines.map((l) => ({
          orderId: order.id,
          productId: l.product.id,
          sellerId: l.product.sellerId,
          titleSnapshot: l.product.title,
          qty: l.qty,
          unitPriceCents: l.product.priceCents,
        })),
        { transaction },
      );
      await OrderStatusHistory.bulkCreate(
        steps.map((s) => ({
          orderId: order.id,
          fromStatus: s.from,
          toStatus: s.to,
          actorType: s.actorType,
          actorId: s.actorId ?? null,
          reason: s.reason ?? null,
          createdAt: s.at,
        })),
        { transaction },
      );

      // Outbox row that matches how the order ended.
      let op;
      if (accepted) {
        op = {
          status: 'SUCCEEDED',
          attempts: faker.number.int({ min: 1, max: 3 }),
          externalRef: `SUP-${n}`,
          lastStatusCode: 202,
        };
      } else if (spec.final === 'FAILED') {
        op = { status: 'FAILED', attempts: 4, lastError: 'server error', lastStatusCode: 500 };
      } else if (spec.final === 'CANCELLED') {
        op = { status: 'SKIPPED', attempts: 0, lastError: 'order is CANCELLED' };
      } else {
        op = { status: 'PENDING', attempts: 0 };
      }
      await ExternalOperation.create(
        {
          orderId: order.id,
          type: 'PLACE_ORDER',
          idempotencyKey: `place-order-${order.id}`,
          // PENDING seed operations are parked (no retry time): the dispatcher must not push seed orders
          // through the simulator on every start. Admin `retry-now` makes one due.
          nextRetryAt: null,
          createdAt: spec.createdAt,
          updatedAt: at,
          ...op,
        },
        { transaction, silent: true },
      );
    }
  });
  return specs.length;
}
