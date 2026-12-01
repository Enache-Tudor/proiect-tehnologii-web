# Package STA: order state machine

Design and trade-offs: [ADR-001](../adr/ADR-001-state-machine.md). This page says where things are
and how to reproduce every scenario.

## What it guarantees

| Guarantee                                                                          | Enforced by                                                                             |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Only the declared edges can be taken, and only by the declared actors              | `stateMachine.js` (`checkTransition` / `assertTransition`)                              |
| A repeated request is a harmless success (`changed: false`), never a second effect | `ordersService.transition()`                                                            |
| Concurrent requests change the order once                                          | write queue (ADR-003) + `WHERE status = ? AND version = ?`                              |
| Reserved stock is returned exactly once, on `CANCELLED` / `FAILED`                 | `transition()` calls `stockService.releaseForOrder` only when the status really changes |
| Writing the database directly cannot produce an illegal transition                 | trigger `trg_orders_status_transition`, generated from the same table                   |
| The history reconstructs the whole path                                            | `order_status_history` (append-only: update and delete are refused by triggers)         |

## Where the code is

| File                                            | Role                                                |
| ----------------------------------------------- | --------------------------------------------------- |
| `apps/api/src/modules/orders/stateMachine.js`   | the graph (`TRANSITIONS`) and the pure functions    |
| `apps/api/src/modules/orders/orders.service.js` | `checkout`, `transition`, `cancelByCustomer`        |
| `apps/api/src/modules/orders/stock.service.js`  | `reserve`, `releaseForOrder`                        |
| `apps/api/src/modules/orders/orders.queries.js` | lists and details for customer, admin, seller       |
| `apps/api/src/modules/orders/orders.routes.js`  | `/orders`, `/admin/orders`, `/seller/orders`        |
| `apps/api/src/db/constraints.js`                | the generated trigger and the other database checks |

## The graph

| From              | To                | Allowed actors                 |
| ----------------- | ----------------- | ------------------------------ |
| CREATED           | AWAITING_SUPPLIER | SYSTEM                         |
| CREATED           | FAILED            | SYSTEM                         |
| CREATED           | CANCELLED         | CUSTOMER (own order), ADMIN    |
| AWAITING_SUPPLIER | CONFIRMED         | SUPPLIER                       |
| AWAITING_SUPPLIER | FAILED            | SUPPLIER (callback `REJECTED`) |
| AWAITING_SUPPLIER | CANCELLED         | CUSTOMER (own order), ADMIN    |
| CONFIRMED         | SHIPPED           | SUPPLIER, ADMIN                |
| CONFIRMED         | CANCELLED         | ADMIN                          |
| SHIPPED           | DELIVERED         | SUPPLIER, ADMIN                |

`DELIVERED`, `CANCELLED` and `FAILED` are terminal. `SELLER` has no transition.

## Reproducing the scenarios

### A. Automated tests (one test per scenario ID)

```bash
npm test                                            # everything (202 tests)
npm test -w apps/api -- test/unit/stateMachine.test.js      # U-SM-01..04
npm test -w apps/api -- test/integration/sta.test.js        # S-01..S-10 + variants
npm test -w apps/api -- -t "S-02"                           # one scenario by its ID
```

Expected: all green. `S-01..S-10` map to `test/integration/sta.test.js`; `S-08` is also in
`constraints.test.js`; `I-PE-03/04` are in `orders-read.test.js`.

### B. Against a running API (real HTTP, real database)

The orders are driven through the public API; the dispatcher is switched off so that new orders stay
`CREATED` while we look at them.

```bash
# terminal 1
npm run seed
DISPATCHER_ENABLED=false npm run dev -w apps/api

# terminal 2
bash scripts/demo-sta.sh
```

Expected output (captured from a real run, `SEED=42`; the product's stock numbers depend on the seed):

```
S-01 / S-02  customer cancels, then repeats the request
  OK   checkout status = 201
  OK   stock reserved (was 16) = 13
  OK   cancel -> HTTP = 200
  OK   cancel -> changed = true
  OK   order status = CANCELLED
  OK   stock restored = 16
  OK   repeat cancel -> HTTP = 200
  OK   repeat cancel -> changed = false
  OK   stock NOT restored twice = 16
  OK   history rows (CREATED, CANCELLED) = 2

S-07  10 simultaneous cancels of one order
  OK   responses with changed:true = 1
  OK   responses with changed:false = 9
  OK   stock after 10 cancels = 16

S-05  customer cannot cancel a CONFIRMED order; another customer gets 404
  OK   owner cancels CONFIRMED -> HTTP = 403
  OK   error code = FORBIDDEN_TRANSITION
  OK   other customer -> HTTP = 404

S-03 / S-06  admin moves the order forward; illegal moves are refused
  OK   CONFIRMED -> SHIPPED = SHIPPED changed=true
  OK   repeat SHIPPED = changed=false
  OK   SHIPPED -> DELIVERED = DELIVERED
  OK   DELIVERED -> CANCELLED -> HTTP = 409
  OK   error code = INVALID_TRANSITION
  OK   unknown status -> HTTP = 400

S-04  admin cannot do a SYSTEM-only transition
  OK   CREATED -> AWAITING_SUPPLIER by ADMIN -> HTTP = 403
  OK   error code = FORBIDDEN_TRANSITION

S-09  allowedTransitions depends on who asks
  OK   admin sees (CREATED) = ["CANCELLED"]
  OK   admin sees (SHIPPED) = ["DELIVERED"]
  OK   customer sees (SHIPPED) = []

S-10  history of a delivered order
  - -> CREATED  by CUSTOMER
  CREATED -> AWAITING_SUPPLIER  by SYSTEM
  AWAITING_SUPPLIER -> CONFIRMED  by SUPPLIER
  CONFIRMED -> SHIPPED  by SUPPLIER
  SHIPPED -> DELIVERED  by SUPPLIER
  OK   path = CREATED>AWAITING_SUPPLIER>CONFIRMED>SHIPPED>DELIVERED

All checks passed.
```

The script exits with status 1 if any check fails. It changes seeded orders (it ships and delivers a
`CONFIRMED` one), so run `npm run seed` again before repeating it.

### C. The database refuses illegal changes even without the API (`S-08`)

```bash
sqlite3 apps/api/data/dev.sqlite "UPDATE orders SET status='CREATED' WHERE status='DELIVERED';"
sqlite3 apps/api/data/dev.sqlite "DELETE FROM order_status_history;"
sqlite3 apps/api/data/dev.sqlite "UPDATE products SET stock=-1 WHERE id=1;"
```

Expected (the rows are untouched):

```
Error: stepping, INVALID_TRANSITION (19)
Error: stepping, CHECK_FAILED:append_only (19)
Error: stepping, CHECK_FAILED:products (19)
```

## Limits

- The trigger checks the pair of states, not who asked; actor rules live in the service and the table.
- `INSERT` into `orders` only validates that the status exists (the seed inserts final states).
- The seed does not change product stock, so seeded orders are consistent in their data, not in stock arithmetic.
