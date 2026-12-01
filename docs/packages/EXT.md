# Package EXT: resilient supplier integration

Design and trade-offs: [ADR-002](../adr/ADR-002-external-integration.md), concurrency notes in
[ADR-003](../adr/ADR-003-sqlite-concurrency.md). This page says where things are and how to reproduce
every scenario.

## How it fits together

```
 checkout (one DB transaction)                       background
 ┌──────────────────────────────┐   ┌───────────────────────────────────────────┐
 │ order CREATED + stock reserved│   │ dispatcher tick (every 500 ms, no overlap)│
 │ + external_operations PENDING │──►│  recoverStale() -> processDueOperations() │
 └──────────────────────────────┘   │   claim -> supplierClient.placeOrder()    │
                                    │   success / retry with backoff / FAILED   │
                                    └───────────────┬───────────────────────────┘
                                                    │ POST /supplier/orders  (Idempotency-Key: place-order-{id})
                                                    ▼
                                         Supplier (simulator, fault injection)
                                                    │ signed callbacks (HMAC), possibly duplicated or early
                                                    ▼
   POST /api/v1/integrations/supplier/callbacks ──► verify HMAC ─► dedupe by eventId ─► ordersService.transition
```

## Where the code is

| File                                                      | Role                                                                                                        |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `apps/api/src/modules/integration/supplierClient.js`      | one attempt per call, deadline over the whole exchange, classifies errors                                   |
| `apps/api/src/modules/integration/integration.service.js` | outbox: enqueue, claim, success / retry / fail, `recoverStale`, `retryNow`, stats; inbound `handleCallback` |
| `apps/api/src/modules/integration/dispatcher.js`          | the background loop (`startDispatcher`)                                                                     |
| `apps/api/src/modules/integration/integration.routes.js`  | the callback endpoint and `/admin/integrations/*`                                                           |
| `apps/api/src/lib/backoff.js`, `lib/hmac.js`              | pure helpers                                                                                                |
| `apps/supplier-sim/src/app.js`                            | the simulator with deterministic fault injection                                                            |

## Configuration

| Variable                                           | Default                 | Meaning                                                 |
| -------------------------------------------------- | ----------------------- | ------------------------------------------------------- |
| `SUPPLIER_BASE_URL`                                | `http://localhost:4001` | where the supplier lives                                |
| `SUPPLIER_WEBHOOK_SECRET`                          | `dev-webhook-secret`    | HMAC secret, the same in the API and the simulator      |
| `SUPPLIER_TIMEOUT_MS`                              | 2000                    | deadline of one attempt                                 |
| `SUPPLIER_MAX_ATTEMPTS`                            | 4                       | attempts before the operation (and the order) fails     |
| `SUPPLIER_BASE_DELAY_MS` / `SUPPLIER_MAX_DELAY_MS` | 500 / 8000              | backoff base and cap                                    |
| `SUPPLIER_LEASE_MS`                                | 30000                   | an `IN_PROGRESS` operation older than this is recovered |
| `DISPATCHER_ENABLED` / `DISPATCHER_INTERVAL_MS`    | true / 500              | background loop                                         |
| `SIM_PORT`, `SIM_CALLBACK_DELAY_MS`                | 4001, 300               | simulator                                               |

## The simulator

Control endpoints (testing and demo only):

| Request                                                                                                                                                                                      | Effect                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `POST /__faults {"script":["500","429","timeout","400","ok"], "retryAfterSec":1, "hangMs":3000, "duplicateCallbacks":false, "autoProgress":true, "rejectNext":false, "callbackDelayMs":300}` | one script entry is consumed per `POST /supplier/orders`; an empty script means `ok` |
| `POST /__reset`                                                                                                                                                                              | forget everything (also stops callbacks still being sent)                            |
| `GET /__state`                                                                                                                                                                               | `{ requests: [{key, fault, at}], orders, pendingFaults }`                            |
| `POST /__orders/:supplierOrderId/events {"type":"CONFIRMED","eventId":"evt-1"}`                                                                                                              | send one callback by hand                                                            |

`429` answers with `Retry-After`; `500` and `400` record nothing; `timeout` waits `hangMs` and then
**does** record the order (the request arrived, the answer is lost).

## Reproducing the scenarios

### A. Automated tests (real simulator on a random port)

```bash
npm test                                                        # everything (202 tests)
npm test -w apps/api -- test/unit/backoff.test.js test/unit/hmac.test.js test/unit/supplierClient.test.js
npm test -w apps/api -- test/integration/ext.test.js            # E-01..E-14 + variants
npm test -w apps/api -- test/integration/ext.test.js -t "E-02:" # one scenario by its ID
```

Expected: all green. The scenarios call `processDueOperations({ now })` with a virtual clock instead of
waiting for the dispatcher; one test ("the background dispatcher drives an order ... on its own") uses real timers.

### B. Against the full stack

```bash
# terminal 1: API + dispatcher on :3000 and the simulator on :4001
npm run seed
npm run dev

# terminal 2
bash scripts/demo-ext.sh
```

Expected output (captured from a real run; it takes about 20 s):

```
E-01  supplier answers 500, then 429 (Retry-After), then OK
  OK   final order status = DELIVERED
  OK   outbox operation = SUCCEEDED after 3 attempts
  OK   requests the supplier saw = 500,429,ok
  OK   orders the supplier recorded = 1
  OK   history path = CREATED>AWAITING_SUPPLIER>CONFIRMED>SHIPPED>DELIVERED
  OK   stock stays consumed = 14

E-02  supplier keeps failing: retries are bounded (4 attempts), then the order FAILS and stock returns
  OK   final order status = FAILED
  OK   outbox operation = FAILED after 4 attempts
  OK   requests the supplier saw (exactly 4) = 500,500,500,500
  OK   stock back to what it was = 14

E-04  supplier rejects with 400: not retryable, fails on the first attempt
  OK   outbox operation = FAILED after 1 attempt(s)
  OK   requests the supplier saw = 400
  OK   stock back = 14

E-03  request reaches the supplier but the answer is lost (timeout): retry creates NO duplicate
  OK   outbox operation = SUCCEEDED after 2 attempts
  OK   requests the supplier saw = timeout,ok
  OK   orders the supplier recorded (one, same key) = 1

E-05  supplier sends every callback 3 times
  OK   history path (each state once) = CREATED>AWAITING_SUPPLIER>CONFIRMED>SHIPPED>DELIVERED
  OK   inbound events stored (3 distinct eventIds) = 3

E-13  supplier accepts, then rejects the order
  OK   history path = CREATED>AWAITING_SUPPLIER>FAILED
  OK   stock back = 10

E-06 / E-07 / E-08  hand-made callbacks (supplier stays silent: autoProgress=false)
  OK   E-08 wrong signature -> HTTP = 401
  OK   E-08 error code = INVALID_SIGNATURE
  OK   E-08 nothing applied = AWAITING_SUPPLIER
  OK   valid callback -> outcome = APPLIED duplicate=false
  OK   E-06 same eventId again = APPLIED duplicate=true
  OK   E-07 new eventId, state already applied = ALREADY_APPLIED
  OK   history path (CONFIRMED once) = CREATED>AWAITING_SUPPLIER>CONFIRMED

All checks passed.
```

(The stock numbers depend on the seed. `E-09..E-12` and `E-14` need exact timing control and exist
only as automated tests.)

### C. By hand: break the supplier and watch the admin view

```bash
curl -s -X POST localhost:4001/__faults -H 'Content-Type: application/json' \
  -d '{"script":["500","429","ok"],"retryAfterSec":1}'
# place an order from the SPA or with curl, then, as admin:
curl -s -c admin.cookie -X POST localhost:3000/api/v1/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"Admin123!"}' > /dev/null
curl -s -b admin.cookie 'localhost:3000/api/v1/admin/integrations/operations?orderId=ID' | jq '.items[0]'
curl -s -b admin.cookie  localhost:3000/api/v1/admin/integrations/stats
curl -s localhost:4001/__state | jq '[.requests[] | .fault]'     # ["500","429","ok"]
```

## Limits

See "Consequences and limits" in ADR-002. In short: one API process, a cancellation after the supplier
accepted is not propagated, callbacks are assumed to arrive in order, and a callback that the supplier
gives up retrying is lost.
