export function toOperationDto(op) {
  return {
    id: op.id,
    orderId: op.orderId,
    type: op.type,
    status: op.status,
    attempts: op.attempts,
    nextRetryAt: op.nextRetryAt ? op.nextRetryAt.toISOString() : null,
    lastError: op.lastError ?? null,
    lastStatusCode: op.lastStatusCode ?? null,
    externalRef: op.externalRef ?? null,
    updatedAt: op.updatedAt.toISOString(),
  };
}

export function toInboundEventDto(e) {
  return {
    eventId: e.eventId,
    type: e.type,
    outcome: e.outcome,
    createdAt: e.createdAt.toISOString(),
  };
}
