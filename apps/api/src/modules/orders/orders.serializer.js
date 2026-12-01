import { TERMINAL_STATUSES, allowedTransitions } from './stateMachine.js';

// `actorType` is the role of whoever is asking: it decides `allowedTransitions`.
// `list: true` drops the history and adds `itemCount`. `items` / `totalCents` can be overridden
// (the seller view only shows, and only sums, the seller's own lines).
export function toOrderDto(
  order,
  { actorType, list = false, items = order.items ?? [], totalCents = order.totalCents },
) {
  const dto = {
    id: order.id,
    status: order.status,
    totalCents,
    supplierOrderId: order.supplierOrderId ?? null,
    items: items.map((i) => ({
      productId: i.productId,
      title: i.titleSnapshot,
      qty: i.qty,
      unitPriceCents: i.unitPriceCents,
      sellerId: i.sellerId,
    })),
    allowedTransitions: allowedTransitions(order.status, actorType),
    isTerminal: TERMINAL_STATUSES.includes(order.status),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
  if (list) return { ...dto, itemCount: dto.items.length };
  return {
    ...dto,
    history: (order.history ?? []).map((h) => ({
      fromStatus: h.fromStatus,
      toStatus: h.toStatus,
      actorType: h.actorType,
      reason: h.reason ?? null,
      at: h.createdAt.toISOString(),
    })),
  };
}
