# Testing

202 tests in 25 files, all green, run with `npm test` (Vitest, `pool: 'forks'`, real HTTP through
Supertest). The suite was run 2-3 times in a row at the end of each phase with no flaky failure (not a
systematic flakiness study).

## How to run

```bash
npm test                                             # everything
npm run coverage                                     # + coverage (thresholds: statements 70, branches 60)
npm test -w apps/api -- test/integration/sta.test.js # one file
npm test -w apps/api -- -t "S-02"                    # tests whose name contains an ID
npm run lint
bash scripts/demo-sta.sh   # against a running API, see docs/packages/STA.md
bash scripts/demo-ext.sh   # against the running stack, see docs/packages/EXT.md
```

`npm run coverage` writes `apps/api/coverage/` (text, HTML and `coverage-summary.json`); it is git-ignored.

## Infrastructure

- `test/helpers/testApp.js`: `createTestApp({ supplierBaseUrl, configOverrides })` builds the real app on a
  **temporary file database** (never `:memory:`, see ADR-003), schema created with `force`, dispatcher off,
  test config (`timeoutMs: 300`, `baseDelayMs: 10`, `maxDelayMs: 50`, `maxAttempts: 4`, `webhookSecret: 'test'`),
  login rate limit effectively off (it has its own tests). `close()` closes the DB and deletes the file.
- `test/helpers/fixtures.js`, `auth.js`, `orders.js`: users, products, carts, `loginAs` (a Supertest agent
  with the session cookie), `placeOrder` (a real checkout through HTTP).
- `test/helpers/ext.js`: a **real simulator** and a **real API** on ephemeral ports (the simulator calls the
  API back), a virtual clock (`drain`) so retries run without waiting, `postCallback` that signs like the supplier.

## Coverage

|                | Statements | Branches   | Functions | Lines  |
| -------------- | ---------- | ---------- | --------- | ------ |
| All files (44) | **98.79%** | **95.39%** | 98.02%    | 98.79% |

**Excluded** from the measurement (`vitest.config.js`): `src/db/seed.js` and `src/server.js`. Both are
entry-point scripts (they run at import time). They are still exercised: `seed.test.js` runs the seed end to
end and checks the data; `hardening.test.js` starts `server.js` as a child process, calls `/health` and
checks that SIGTERM ends with exit code 0. The supplier simulator (`apps/supplier-sim`) is not in the
measurement either (it lives outside `apps/api/src`) but `simulator.test.js` and the EXT scenarios exercise it.

**Not covered (defensive branches, 1-4% of the code):**

| Where                                                                                  | What                                                                                                                                                       |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `integration.service.js` 193-195                                                       | the guard that logs and continues if processing one operation throws unexpectedly                                                                          |
| `integration.service.js` 268-270, `orders.service.js` 129-131, `auth.service.js` 28-29 | fallbacks for two **processes** racing on the same unique key. Inside one process the write queue makes them unreachable, and no multi-process test exists |
| `supplierClient.js` 54-64                                                              | reading the response body itself throwing (a stalled body is covered, through the deadline)                                                                |
| `lib/logger.js`                                                                        | level filtering / default arguments                                                                                                                        |
| serializers                                                                            | `?? null` branches for optional fields                                                                                                                     |

## Test matrix (design document section 13)

**Unit**

| ID               | File                                                                                                                                              | What it checks                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| U-SM-01..04      | `unit/stateMachine.test.js`                                                                                                                       | every (from, to, actor) triple, terminal states and `allowedTransitions`, `assertTransition` errors (409 / 403 / 400), number of edges    |
| U-BO-01, U-BO-02 | `unit/backoff.test.js`                                                                                                                            | exponential growth, cap, jitter in [50%, 100%], `Retry-After` wins but is capped, `parseRetryAfter` for seconds, dates and invalid values |
| U-HM-01          | `unit/hmac.test.js`                                                                                                                               | valid signature passes; tampered body, tampered signature, wrong secret, wrong length, non-hex, missing: false                            |
| U-SC-01          | `unit/supplierClient.test.js`                                                                                                                     | 202 + `Idempotency-Key` sent, 429 with `Retry-After`, 5xx, other 4xx, bad responses, network error, abort, stalled body                   |
| (extra)          | `unit/stock.test.js`, `dispatcher.test.js`, `rateLimit.test.js`, `shutdown.test.js`, `config.test.js`, `duration.test.js`, `errorHandler.test.js` | stock SQL safety, non-overlapping ticks, limiter, shutdown order and timeout, config merge, error mapping                                 |

**Integration: auth, permissions, catalog, checkout**

| ID               | File                                      | What it checks                                                                                                                                        |
| ---------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| I-AU-01..04      | `integration/auth.test.js`                | register / login / me, `HttpOnly` cookie, no hash or token in any body; identical 401; duplicate email, `ADMIN` refused; invalid input with `details` |
| I-PE-01          | `integration/auth.test.js`                | 401 anonymous, 403 wrong role (probe routes with the real middleware; the real routes are covered by the other files)                                 |
| I-PE-02          | `integration/catalog.test.js`             | another seller's product: read, edit, archive give 404                                                                                                |
| I-PE-03, I-PE-04 | `integration/orders-read.test.js`         | another customer's order: 404; a seller sees only own lines                                                                                           |
| I-CA-01..04      | `integration/catalog.test.js`             | pagination without overlap, filters, sorts, archived hidden, `GET /seller/products/:id`                                                               |
| I-CO-01..05      | `integration/checkout.test.js`            | success, idempotent replay, validation and rollback, atomic stock, **20 buyers for 5 units**                                                          |
| I-CO-06          | `checkout.test.js`, `constraints.test.js` | the database refuses negative stock                                                                                                                   |

**STA** (`integration/sta.test.js`, `orders-read.test.js`, `constraints.test.js`): S-01 to S-10 as in the
design document, plus: cancel without a body, cancel from `AWAITING_SUPPLIER`, admin cancel of `CONFIRMED`,
a lost optimistic lock (`409 CONCURRENT_MODIFICATION`, stubbed), stock returned for `FAILED`, repeated
`FAILED`, lists for customer, admin (status, customer, date range) and seller.

**EXT** (`integration/ext.test.js`, real simulator): E-01 to E-14 as in the design document, plus: supplier
unreachable (`E-02b`), in-lease operation left alone (`E-12b`), `E-11b` (accepted, then cancelled, then
`CONFIRMED`), `E-14b` (`Retry-After` honoured when the cap allows), racing workers send one request,
no retry before `nextRetryAt`, mismatched / unknown order references, out-of-order events, payload
validation, concurrent deliveries of one `eventId`, the real background dispatcher.
`integration-admin.test.js`: operations list, stats, `retry-now`. `simulator.test.js`: the simulator itself.

**Other:** `hardening.test.js` (login rate limit, helmet headers, SPA serving incl. path traversal, `server.js`
as a real process), `query-plans.test.js` (`EXPLAIN QUERY PLAN` guards), `seed.test.js` (120 coherent orders,
deterministic data), `health.test.js`, `constraints.test.js` (every trigger, `withTransaction`).

## Mutation checks done by hand

To check that the tests can fail, a guarantee was removed on purpose and the suite was run, then the change
was reverted. These are manual (there is no mutation-testing tool in the project):

| Guarantee removed                                | Result                                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------------- |
| `stock >= qty` guard in the stock update         | 4 tests failed                                                         |
| the in-process write queue                       | 4 tests failed                                                         |
| repeated-request handling in `transition()`      | 5 tests failed                                                         |
| stock release on `CANCELLED` / `FAILED`          | 6 tests failed                                                         |
| the retry bound (`maxAttempts`)                  | `E-02` failed                                                          |
| skipping operations of cancelled orders          | `E-10` failed                                                          |
| 4xx treated as retryable                         | `E-04` failed                                                          |
| the `eventId` lookup **only**                    | nothing failed (the `UNIQUE` index layer covers it; this is by design) |
| the `eventId` lookup **and** the unique fallback | `E-05`, `E-06` failed                                                  |
| the `(status, price_cents)` index                | 2 plan tests failed                                                    |

## Gaps and risks

- **No multi-process test.** Everything concurrent runs in one Node process; the cross-process fallbacks
  and the `SQLITE_BUSY` retry are untested (ADR-003).
- **No browser / end-to-end test.** That part belongs to the frontend team. The API is tested through HTTP only.
- **The load test ran once per level** (`docs/capacity.md`): run-to-run variance is not known. k6 shared the
  CPU with the API.
- **Real timers in places.** The EXT scenarios use small real timeouts (300 ms client deadline, 700 ms hang);
  a heavily loaded CI machine could make them slower, though no run failed.
- **Logging rule (never log passwords, tokens, bodies) is not enforced by a test.** It was checked by reading
  every logging call site: none receives request bodies, headers or cookies. The unhandled-error handler
  logs the message and stack of the error and the request id, method and path.
- **The supplier is a simulator.** Its behaviour follows the design document, not a real provider's contract.
