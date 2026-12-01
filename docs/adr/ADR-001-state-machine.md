# ADR-001: Order state machine (package STA)

**Status:** accepted, implemented in phases 0, 3 and 4. **Date:** 2026-12-01.

## Problem

An order must never reach an illegal state, whatever happens: a repeated request, ten concurrent
requests, a buggy code path, or somebody writing to the database directly. Stock is tied to the
lifecycle (reserved at checkout, returned on `CANCELLED` / `FAILED`), so an illegal or duplicated
transition is also a stock bug.

## Alternatives considered

|     | Option                                                                                                     | Verdict                                                                                                                                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a   | `if (status === ...)` checks scattered through controllers                                                 | rejected: rules end up duplicated and cannot be tested exhaustively                                                                                                                            |
| b   | A state-machine library (XState)                                                                           | rejected: 7 states and 9 edges, no nesting or parallel states, and a new dependency (design doc §0.7 forbids dependencies outside §2). The database trigger needs plain `from>to` pairs anyway |
| c   | **A declarative table + pure functions + conditional update + a DB trigger generated from the same table** | **chosen**                                                                                                                                                                                     |

## Decision

`apps/api/src/modules/orders/stateMachine.js` is the only place the graph is written:

```
CREATED ──► AWAITING_SUPPLIER ──► CONFIRMED ──► SHIPPED ──► DELIVERED
   │               │                  │
   ├──► FAILED     ├──► FAILED        └──► CANCELLED
   └──► CANCELLED  └──► CANCELLED
```

Each edge lists the actor types allowed to take it (`TRANSITIONS`). Everything else derives from it:

1. **Pure checks:** `checkTransition`, `assertTransition`, `allowedTransitions`, `canActorEverReach`.
2. **Service:** `ordersService.transition()` is the only code that changes `orders.status`. Inside one
   write transaction it loads the order, handles a repeated request, asserts the edge, updates with
   `WHERE id = ? AND status = ? AND version = ?` (optimistic lock), appends a history row and, for
   `CANCELLED` / `FAILED`, returns the reserved stock.
3. **Database:** `db/constraints.js` builds the trigger `trg_orders_status_transition` from
   `allTransitionPairs()` at every start, so even a raw `UPDATE` cannot make an illegal move.
4. **API contract:** `allowedTransitions` in the order DTO is computed with `allowedTransitions(status, role)`;
   the frontend renders buttons only from it.

Decisions worth knowing:

- **Repeated request = success without effect.** Asking for the state the order is already in returns
  `200 { changed: false }`: no new history row, stock is not released a second time. If the actor could
  never have reached that state (a customer "confirming"), it is `403 FORBIDDEN_TRANSITION` instead of a
  silent no-op.
- **`CREATED -> FAILED` exists** (added after v1.0 of the design): when the supplier cannot be reached
  after all attempts, the order must fail while still `CREATED`, and the stock must come back.
- **`SELLER` has no transition.** Fulfilment belongs to the supplier.
- **Ownership is not part of the machine.** The machine knows the actor _type_; "this customer's own
  order" is enforced in the query (`WHERE id = ? AND customer_id = ?`), so someone else's order is a 404.

## Evidence

- `U-SM-01..04`: for **every** (from, to, actor) triple, `checkTransition` is `ok` exactly when the table says so.
- `S-01..S-10` (HTTP, real database), including `S-07` (10 simultaneous cancels: exactly one
  `changed: true`, stock returned once) and `S-08` (the trigger rejects `DELIVERED -> CREATED`).
- `scripts/demo-sta.sh` reproduces the scenarios against a running API (see `docs/packages/STA.md`).
- Mutation checks done by hand during phase 4: removing the repeated-request branch made 5 tests fail;
  removing the stock release made 6 fail. Both changes were reverted.

## Consequences and limits

- The trigger validates the **pair** of states, not the actor: the actor is not stored on `orders`.
  Actor rules are enforced by the service and by `stateMachine.js` only.
- `INSERT` into `orders` only checks that the status exists, because the seed inserts orders directly
  in their final state (the seed writes a valid history path for each of them).
- Adding a state or edge is a one-place change plus its tests; the trigger follows on the next start.
- A lost optimistic lock is reported as `409 CONCURRENT_MODIFICATION` (tested with a stubbed update).
  In a single-process deployment the write queue (ADR-003) normally prevents it from happening.
