# Architecture

Marketplace backend: a single Node.js process serving a JSON REST API under `/api/v1`, a SQLite database,
a background dispatcher for the supplier integration, and (separately) a supplier simulator.

```
 Browser (React SPA, built by the frontend team)
        │  /api/v1/*  (cookie mp_session, JSON)             same origin in production (STATIC_DIR)
        ▼                                                    proxied by Vite in development
 ┌───────────────────────────── API process (apps/api) ─────────────────────────────┐
 │ helmet · request id · JSON (raw body kept) · cookies · authenticate                │
 │ routes ──► services ──► Sequelize models ──► SQLite (WAL, triggers)                │
 │   │  validate(zod)   │  one write transaction at a time (in-process queue)         │
 │   │  requireRole     └─► external_operations (outbox) ◄── dispatcher (every 500 ms)│
 │   │                                                         │ supplierClient       │
 │   └─ POST /integrations/supplier/callbacks (HMAC) ◄─────────┼──────────┐           │
 └─────────────────────────────────────────────────────────────┼──────────┼───────────┘
                                                               ▼          │ signed callbacks
                                              Supplier simulator (apps/supplier-sim)
```

## Repository layout

| Path                       | Contents                                                                                                            |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/server.js`   | composition: config, database, context, app, dispatcher, graceful shutdown                                          |
| `apps/api/src/app.js`      | `createApp(ctx)`: middleware order, routes, error handling; never calls `listen` (tests)                            |
| `apps/api/src/context.js`  | `createContext`: wires the services together                                                                        |
| `apps/api/src/config.js`   | `loadConfig(overrides)` from the environment (deep merge for tests)                                                 |
| `apps/api/src/db/`         | `database.js` (WAL, write queue), `models.js`, `constraints.js` (triggers), `schema.js`, `seed.js`, `seedOrders.js` |
| `apps/api/src/lib/`        | `errors`, `backoff`, `hmac`, `pagination`, `duration`, `logger`, `static`, `shutdown`                               |
| `apps/api/src/middleware/` | `auth`, `validate`, `errorHandler`, `rateLimit`                                                                     |
| `apps/api/src/modules/`    | `auth`, `catalog`, `cart`, `orders`, `integration`: each with `*.routes.js`, `*.service.js`, `*.schemas.js`         |
| `apps/supplier-sim/`       | the supplier simulator (a separate Express app)                                                                     |
| `load/`                    | the k6 script (`catalog-and-checkout.k6.js`)                                                                        |
| `scripts/`                 | `demo-sta.sh`, `demo-ext.sh`, `lib.sh`                                                                              |
| `docs/`                    | this file, `testing.md`, `capacity.md`, `changes-vs-design.md`, `adr/`, `packages/`                                 |

## Layers and rules

- **Dependency direction:** routes -> services -> models. Services know nothing about `req` / `res`; routes
  never touch models.
- **Routes** only validate (zod, `.strict()` bodies, results in `req.valid`), call a service and serialize.
  Responses go through serializers, never the raw model, so `passwordHash` cannot leak.
- **Services** hold the logic and the transactions. All writes go through `db.withTransaction(fn, outer?)`.
- **Errors** are `AppError(status, code, message, details)`; the error handler produces the uniform body
  `{ "error": { code, message, details? } }` and maps database and parsing errors. Unknown errors are a generic 500
  that logs the request id and the error, never sensitive data.
- **Money** is always an integer number of cents. Dates are ISO 8601 UTC.

## Request lifecycle

1. `helmet`, request id (`X-Request-Id`), `express.json` (100 kb limit, keeps the raw body for HMAC), `cookie-parser`.
2. `authenticate`: reads the `mp_session` cookie or `Authorization: Bearer`; an invalid token means anonymous.
3. The route: `requireRole(...)`, then `validate(...)`, then the handler. Express 5 forwards errors from
   async handlers automatically.
4. Authorization **on the object** is part of the query (`WHERE id = ? AND customer_id = ?`): someone else's
   object is a 404, so existence is not revealed.
5. Unknown `/api/*` is a JSON 404; with `STATIC_DIR` set, any other GET falls back to the SPA's `index.html`.

## Authentication

Passwords: bcryptjs cost 10 (8-72 bytes, a letter and a digit). Login answers identically for an unknown
email and a wrong password (a dummy hash is compared to keep the timing similar). Session: HS256 JWT
(`sub` = user id, `role`, `exp` = `JWT_TTL`) in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` in production;
the token never appears in a response body. `ADMIN` accounts can only come from the seed. Login is limited to
10 attempts per minute per IP (in memory).

**CORS is disabled on purpose.** In development the frontend's dev server proxies `/api` to `:3000`; in
production the API serves the built SPA from `STATIC_DIR`, so browser and API share one origin and no
cross-origin request exists.

## Data

SQLite through Sequelize (`underscored` columns, explicit table names). Tables: `users`, `categories`,
`products`, `cart_items`, `orders`, `order_items`, `order_status_history` (append-only), `external_operations`
(the outbox) and `inbound_events` (append-only de-duplication of callbacks). Invariants live in the database
as triggers because Sequelize does not emit `CHECK` constraints on SQLite: non-negative stock and price,
`qty > 0`, valid roles and statuses, the order state graph (generated from `stateMachine.js`) and the two
append-only tables. Key indexes: `products(status, created_at)`, `(status, category_id, price_cents)`,
`(status, price_cents)`; `orders(customer_id, idempotency_key)` UNIQUE.

## The two architectural packages

- **STA** (order state machine): [ADR-001](adr/ADR-001-state-machine.md), [STA.md](packages/STA.md).
- **EXT** (resilient supplier integration): [ADR-002](adr/ADR-002-external-integration.md), [EXT.md](packages/EXT.md).
- Concurrency on SQLite underneath both: [ADR-003](adr/ADR-003-sqlite-concurrency.md).

## Running it

```bash
npm install
npm run seed          # 1 admin, 5 sellers, 30 customers, 20 categories, 600 products, 120 orders
npm run dev           # API :3000 (+ dispatcher) and the supplier simulator :4001
npm test              # 202 tests
```

Seeded accounts: `admin@example.com` / `Admin123!`, `seller1..5@example.com` / `Seller123!`,
`customer1..30@example.com` / `Customer123!`. Configuration is documented in `.env.example`;
in production `JWT_SECRET` is mandatory. `SEED_PRODUCTS=10000 npm run seed` creates a larger catalog.

## Known limitations

- **One API instance:** the write queue, the dispatcher and the login limiter are in-process.
- No payments; no cancellation sent to the supplier after it accepted the order.
- JWT is not revocable server side (logout only clears the cookie); the 2 h lifetime limits the exposure.
- Text search is `LIKE '%q%'` and title sorting uses `lower(title)`: both are linear in the number of products.
- The login limiter keys on `req.ip`; behind a reverse proxy `trust proxy` must be configured.
- The deviations from the design document are listed in [changes-vs-design.md](changes-vs-design.md);
  measured performance and the query-plan review are in [capacity.md](capacity.md).
