// Outbox for the external supplier (EXT). Phase 3 only needs `enqueuePlaceOrder`;
// processing, retries and recovery arrive in phase 5.
export function createIntegrationService({ models }) {
  const { ExternalOperation } = models;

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

  return { enqueuePlaceOrder };
}
