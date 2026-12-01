# ADR-002: Resilient integration with the supplier (package EXT)

**Status:** accepted, implemented in phase 5. **Date:** 2026-12-01.

## Problem

After checkout the order must be sent to an external supplier that can answer `429`, `500`, never
answer at all (timeout), answer after we gave up, and later send callbacks that can be duplicated,
late or forged. The customer must not wait for the supplier, a retry must never create a second order
at the supplier, and a duplicate callback must never apply a state twice.

## Alternatives considered

|     | Option                                                                                           | Verdict                                                                                |
| --- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| a   | Call the supplier inside the checkout request, retry in a loop                                   | rejected: the customer waits, retries hold a request open, and a crash loses the order |
| b   | In-memory background retry                                                                       | rejected: lost on restart                                                              |
| c   | **Persistent outbox + dispatcher + deterministic idempotency key + de-duplication by `eventId`** | **chosen**                                                                             |
| d   | External queue (Redis / BullMQ)                                                                  | rejected: extra infrastructure that the requirements do not justify                    |

## Decision

**Outbound (our request to the supplier)**

- Checkout writes the order **and** an `external_operations` row (`PENDING`) in the same transaction.
  The key is `place-order-{orderId}` and is `UNIQUE`, so an order cannot be queued twice.
- The dispatcher (`setInterval`, ticks never overlap) runs `recoverStale()` then `processDueOperations()`.
  For each due operation, `processOperation()`:
  1. **claims** it in a transaction (`PENDING -> IN_PROGRESS`, `attempts + 1`); if the order is no longer
     `CREATED` (cancelled meanwhile) the operation becomes `SKIPPED` and **no request is sent**;
  2. calls the supplier **outside any transaction** with header `Idempotency-Key` = the operation key;
  3. on success: operation `SUCCEEDED`, order gets `supplierOrderId` and moves to `AWAITING_SUPPLIER`;
  4. on a retryable error with attempts left: back to `PENDING` with `nextRetryAt = now + backoff`;
  5. on a non-retryable error or after `SUPPLIER_MAX_ATTEMPTS` (default 4): operation `FAILED` and the
     order moves `CREATED -> FAILED` (stock returned, see ADR-001).
- The client does exactly one attempt per call and classifies the result:

  | Result                                                             | kind           | Retry  |
  | ------------------------------------------------------------------ | -------------- | ------ |
  | 2xx with a valid `supplierOrderId`                                 | success        |        |
  | deadline passed (covers connect, headers **and** reading the body) | `TIMEOUT`      | yes    |
  | connection error                                                   | `NETWORK`      | yes    |
  | 429 (reads `Retry-After`)                                          | `RATE_LIMITED` | yes    |
  | 5xx                                                                | `SERVER_ERROR` | yes    |
  | other 4xx                                                          | `REJECTED`     | **no** |
  | 2xx without a valid `supplierOrderId`                              | `BAD_RESPONSE` | no     |

- Backoff is "equal jitter": `exp = min(max, base * 2^(attempt-1))`, delay in `[exp/2, exp]`. A longer
  `Retry-After` wins but is capped at `SUPPLIER_MAX_DELAY_MS`.
- `recoverStale()` returns operations stuck in `IN_PROGRESS` longer than the lease (30 s) to `PENDING`.
  Re-sending is safe because of the idempotency key: the supplier answers `200 { duplicate: true }`.
- The "request arrived, answer lost" case is handled by the same key: the retry reaches the supplier,
  which recognises it and does not create a second order (`E-03`).

**Inbound (the supplier's callbacks)** `POST /api/v1/integrations/supplier/callbacks`

1. The HMAC-SHA256 of the **raw** body is verified with `timingSafeEqual`; failure is `401 INVALID_SIGNATURE`
   and nothing is stored.
2. Inside one transaction: an `eventId` already seen returns `200 { duplicate: true }` with the stored
   outcome; otherwise the outcome is one of `UNKNOWN_ORDER`, `MISMATCHED_REFERENCE`, `ALREADY_APPLIED`,
   `IGNORED_INVALID_TRANSITION` or `APPLIED` (the last one goes through `ordersService.transition`).
3. If the order is still `CREATED` (the callback overtook our handling of the supplier's 202), the answer
   is `409 ORDER_NOT_READY` and the event is **not** stored, so the supplier's retry is processed normally.
4. Two layers prevent double application: `UNIQUE(inbound_events.event_id)` and the conditional state
   change. Removing only one layer does not change behaviour (the other covers it); removing both does.

## Evidence

- Unit: `U-BO-01/02` (backoff, `Retry-After`), `U-HM-01` (HMAC), `U-SC-01` (client classification and deadline).
- Integration against a **real simulator** on an ephemeral port: `E-01..E-14`, plus variants (supplier
  unreachable, racing workers, retry not before `nextRetryAt`, the background dispatcher on its own).
- `scripts/demo-ext.sh` runs the scenarios against the full stack (see `docs/packages/EXT.md`).
- Mutation checks done by hand: removing the retry bound broke `E-02`; sending requests for cancelled
  orders broke `E-10`; treating 4xx as retryable broke `E-04`; removing both de-duplication layers broke
  `E-05` and `E-06`.
- Bugs found by the tests and fixed: `Retry-After: -5` was parsed as a year and became 0 ms; seeded
  `PENDING` operations were sent to the simulator on every start (they are now parked, `nextRetryAt = null`).

## Consequences and limits

- One process only: the dispatcher and the claim assume a single API instance (the claim is conditional,
  so a second instance would not double-send, but this was not tested).
- **Cancelling after the supplier accepted is not propagated** to the supplier (documented limitation).
- Ordering of callbacks is assumed sequential. An out-of-order event (`DELIVERED` while still
  `AWAITING_SUPPLIER`) is stored as `IGNORED_INVALID_TRANSITION` and not applied.
- **A callback the supplier gives up on is lost.** The simulator retries a delivery 5 times (about 2 s of
  waiting in total). If a real supplier gave up while we answered `ORDER_NOT_READY`, the order would stay
  `AWAITING_SUPPLIER`, and later events would be ignored as invalid transitions. An admin can only cancel it.
- The HMAC covers the body but there is no timestamp tolerance, so a captured valid callback could be
  replayed; `eventId` de-duplication limits the damage to events that were never delivered.
- One shared webhook secret, no rotation.
