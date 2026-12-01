# ADR-003: Concurrency on SQLite

**Status:** accepted, implemented in phases 0 and 3, measured in phase 6. **Date:** 2026-12-01.

## Problem

Checkout is a concurrent read-modify-write on shared stock, on a database that allows **one writer at
a time**. 20 customers buying the last 5 units must produce exactly 5 orders and stock 0, never
`SQLITE_BUSY` errors and never negative stock.

## Alternatives considered

|     | Option                                                                                              | Verdict                                                                                |
| --- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| a   | PostgreSQL with `SELECT ... FOR UPDATE`                                                             | the right answer for scale-out, but the project is specified on SQLite                 |
| b   | SQLite with default (DEFERRED) transactions                                                         | rejected: two readers that both try to upgrade to a write lock collide (`SQLITE_BUSY`) |
| c   | **SQLite in WAL mode + `IMMEDIATE` transactions + an in-process write queue + conditional updates** | **chosen**                                                                             |

## Decision

- `journal_mode=WAL` (readers do not block the writer, and the writer does not block readers) and
  `foreign_keys=ON`.
- Sequelize uses `transactionType: IMMEDIATE`, so a write transaction takes the write lock when it begins.
- `db.withTransaction(fn, outer?)`: a transaction passed in is **reused** (services compose without
  deadlocking); otherwise the work is appended to an in-process promise chain, so write transactions of
  this process run one after another and never contend with each other.
- Correctness does not rely on the queue alone. Stock is reserved with one atomic statement
  (`UPDATE products SET stock = stock - :qty WHERE id = ? AND status = 'ACTIVE' AND stock >= :qty`)
  and `0` rows updated means `OUT_OF_STOCK`; order transitions use the optimistic lock of ADR-001; a
  trigger refuses `stock < 0`. `qty` is only interpolated after `Number.isSafeInteger(qty) && qty > 0`.
- **No external HTTP call is made inside a transaction**: the supplier is called between the claim and
  the result transactions (ADR-002), so a slow supplier never holds the write lock.
- `retry: { max: 10, match: [/SQLITE_BUSY/] }` is configured as a safety net for a second process (for
  example `npm run seed` while the API is running).

## Evidence

- `I-CO-05`: 20 customers, stock 5: exactly 5 `201`, 15 `409 OUT_OF_STOCK`, stock 0, 5 orders.
  A variant with `qty = 2` shows no overselling; `S-07`: 10 simultaneous cancels change the order once.
- Mutation checks: removing the `stock >= qty` guard made 4 tests fail (only the trigger was left to stop
  negative stock); removing the write queue made 4 tests fail (`I-CO-05`, the `qty > 1` variant and both
  `withTransaction` tests).
- Load test (`docs/capacity.md`): 3 181 checkouts under load, all consistent, no negative stock. At
  22 checkouts/s the checkout p95 was 232 ms: the write queue was **not** the first bottleneck; the CPU of
  the Node process was.

## Consequences and limits

- Writes are serialized: there is a ceiling on checkout throughput. It was not reached in the tests.
  This is the point where PostgreSQL (option a) or several instances would be needed.
- The in-process queue protects only **one** API instance. With several processes the invariants still
  hold (conditional updates and triggers are enforced by SQLite itself), but this was **not tested**, and
  the `SQLITE_BUSY` retry path is not exercised by any test.
- Tests use a temporary **file** database, never `:memory:`: Sequelize shares one connection for an
  in-memory database, so concurrent transactions would interleave and the concurrency tests would prove nothing.
