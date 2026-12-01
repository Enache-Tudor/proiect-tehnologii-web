import { TERMINAL_STATUSES, allowedTransitions } from './stateMachine.js';

// `actorType` is the role of whoever is asking: it decides `allowedTransitions`.
export function toOrderDto(order, { actorType }) {
  return {
    id: order.id,
    status: order.status,
    totalCents: order.totalCents,
    supplierOrderId: order.supplierOrderId ?? null,
    items: (order.items ?? []).map((i) => ({
      productId: i.productId,
      title: i.titleSnapshot,
      qty: i.qty,
      unitPriceCents: i.unitPriceCents,
      sellerId: i.sellerId,
    })),
    history: (order.history ?? []).map((h) => ({
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      actorType: h.actorType,
      reason: h.reason ?? null,
      at: h.createdAt.toISOString(),
    })),
    allowedTransitions: allowedTransitions(order.status, actorType),
    isTerminal: TERMINAL_STATUSES.includes(order.status),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
}
