# Capacity and performance

Measured with the k6 script `load/catalog-and-checkout.k6.js`. All numbers below were measured on
the machine described here; nothing is extrapolated unless it says "estimate".

## 1. Environment

|              |                                                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Machine      | Apple M2, 8 cores, 8 GB RAM                                                                                                            |
| OS / runtime | macOS 26.3, Node v22.9.0, k6 v2.3.0                                                                                                    |
| Topology     | API, supplier simulator **and k6 on the same machine** (k6 competes with the API for CPU, so the API numbers are slightly pessimistic) |
| API          | `NODE_ENV=production`, dispatcher on (500 ms), one process, SQLite file in WAL mode                                                    |
| Supplier     | simulator with `SIM_CALLBACK_DELAY_MS=50`: every order gets the full CONFIRMED -> SHIPPED -> DELIVERED callback chain                  |
| Data         | `SEED_PRODUCTS=10000 npm run seed`: 36 users, 20 categories, 10 000 products, 120 orders. DB 3.0 MB after seed, 10.1 MB after the run  |

## 2. How to reproduce

```bash
# terminal 1: data + supplier simulator
SEED_PRODUCTS=10000 DB_STORAGE=/tmp/load.sqlite npm run seed
SIM_PORT=4001 SIM_CALLBACK_DELAY_MS=50 SUPPLIER_WEBHOOK_SECRET=load-secret node apps/supplier-sim/src/server.js

# terminal 2: API in production mode
NODE_ENV=production JWT_SECRET=load-test-secret PORT=3000 PUBLIC_BASE_URL=http://localhost:3000 \
  DB_STORAGE=/tmp/load.sqlite SUPPLIER_BASE_URL=http://localhost:4001 SUPPLIER_WEBHOOK_SECRET=load-secret \
  DISPATCHER_ENABLED=true node apps/api/src/server.js

# terminal 3: the three levels (10, 50, 100 VUs x 2 min, 15 s apart, about 7 min in total)
k6 run --summary-export=load/results/summary.json load/catalog-and-checkout.k6.js
```

Re-seed between runs: checkouts consume stock and create orders. Single maximum-pressure level
(saturation probe): `LEVELS=100 THINK_MAX_S=0.1 STAGE_SECONDS=60 k6 run ...`.

**Mix per iteration:** 70% `GET /products` (random filters, sort, page, `q` in 10% of them), 15%
`GET /products/:id`, 10% `PUT /cart/items/:id`, 5% checkout (empty the cart, add two products,
`POST /orders` with a fresh `Idempotency-Key`). Think time 0.1-0.5 s. `setup()` registers one
customer per virtual user and keeps the session cookie; the token only travels in the `Cookie`
header, never in a body.

**Thresholds** (proposed objective, to be validated with the professor): `http_req_failed < 1%`
(the expected 409 `OUT_OF_STOCK` is marked as expected), catalog `p(95) < 300 ms`, checkout
`p(95) < 800 ms`.

## 3. Results

### 3.1 The three levels (run 2, the reference run)

All thresholds passed. 71 961 requests, **0 failed** (0.00%), 68 584 checks, 100% passed.

| Level   | Throughput (approx.) | Catalog p50 / p90 / p95  | Checkout p50 / p90 / p95 | API CPU avg / max | API RSS |
| ------- | -------------------- | ------------------------ | ------------------------ | ----------------- | ------- |
| 10 VUs  | 35 req/s             | 5.2 / 13.7 / **16.6** ms | 3.9 / 6.9 / **8.0** ms   | 24% / 41%         | 107 MB  |
| 50 VUs  | 177 req/s            | 2.8 / 9.8 / **12.5** ms  | 3.6 / 8.5 / **11.3** ms  | 55% / 68%         | 102 MB  |
| 100 VUs | 351 req/s            | 4.4 / 13.9 / **18.2** ms | 5.2 / 16.9 / **23.6** ms | 98% / 119%        | 106 MB  |

(Throughput is derived from k6's per-second iteration counters; CPU is `ps` sampled every 2 s,
100% = one full core. The level-10 p50 is higher than level 50, probably
because it runs first and includes warm-up (not verified). Individual maxima reached 0.8-0.9 s at levels 50 and 100: isolated spikes, not
visible in p95.)

Business outcome of the run: **3 181 orders created, 0 `OUT_OF_STOCK`, all 3 181 reached
DELIVERED** through 9 543 supplier callbacks (all `APPLIED`, none lost or duplicated). No negative
stock, no `error`/`warn` line in the API log, outbox operations: 3 281 `SUCCEEDED` (3 181 + 100
from the seed), none new `FAILED`.

### 3.2 Saturation probe

One level, 100 VUs, think time 0.1 s, 60 s:

|                    |                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------- |
| Throughput         | **519 req/s** (448 iterations/s), 22.7 checkouts/s (1 528 orders)                                     |
| Catalog p50 / p95  | 70 / **124** ms                                                                                       |
| Checkout p50 / p95 | 163 / **232** ms                                                                                      |
| Errors             | 0 of 34 907 requests                                                                                  |
| API CPU            | avg 126%, max 157% (more than one core: the main thread plus SQLite's worker threads), RSS max 188 MB |

The thresholds still pass, but latencies are about 7x higher than in the 100-VU level above, so
this is close to where the single API process stops scaling on this machine.

### 3.3 Capacity estimate and likely bottleneck

- **Estimate:** one API instance on this hardware serves roughly **350 req/s with comfortable
  latency (p95 < 25 ms)** and about **500 req/s before latencies start to climb** (this includes
  about 4-5% checkouts). I did not push past that, so it is not a measured breaking point.
- **Bottleneck (probable, from CPU readings, not from profiling):** CPU of the single Node process
  (Sequelize + JSON serialization), not the database. The anticipated SQLite single-writer limit
  did **not** show up: with 22 checkouts/s, the serialized write queue kept checkout p95 at 232 ms.
  Under the probe the checkout median (163 ms) rose faster than the catalog median (70 ms),
  which is consistent with checkouts waiting behind the write queue and the busy event loop.
- Writes are serialized by design (ADR-003): a much higher checkout rate would eventually hit the
  write queue first. That is the point where PostgreSQL or several instances would be needed.

### 3.4 Method notes (read before quoting the numbers)

- **Run 1 was discarded.** Its script reused 30 shared customer carts, so carts grew large and
  about 92% of checkouts returned 409 (one zero-stock product in a big cart fails the whole
  order: only 252 of roughly 3 000 attempts succeeded, an estimate from the order count). The
  "checkout" latency then mostly described the failure path. The script now gives each VU its
  own customer and only picks products with enough stock.
- Each level was run **once**: run-to-run variance is unknown.
- Closed workload with think time: throughput depends on it (see the probe for the no-think case).
- k6 and the API share the CPU, so a dedicated load generator would show somewhat better numbers.

## 4. Query plans (`EXPLAIN QUERY PLAN`, 10 000 products)

Averages over 30 executions of the exact SQL Sequelize generates (ms):

| Query                       | Plan                                                           | Before | After               |
| --------------------------- | -------------------------------------------------------------- | ------ | ------------------- |
| Default list (newest)       | `SEARCH ... USING INDEX products_status_created_at`, no sort   | 0.21   | 0.21                |
| Category + price sort       | `USING INDEX products_status_category_id_price_cents`, no sort | 0.23   | 0.23                |
| Price sort, no category     | was `products_status_created_at` + **TEMP B-TREE** sort        | 2.9    | **0.06**            |
| **COUNT for `total`**       | was the same query with 2 pointless LEFT JOINs                 | 3.05   | **0.29**            |
| Title sort (`lower(title)`) | index on status + TEMP B-TREE sort                             | 4.2    | 4.2 (accepted)      |
| `q` search (`LIKE '%x%'`)   | narrowed by status, then scans those rows                      | 3.8    | 3.8 (accepted, §17) |
| Deep page (offset 8 000)    | index scan + skip                                              | 2.6    | 2.6                 |

Changes made because of these measurements:

1. New index `(status, price_cents)` for price sorts without a category filter (2.9 ms -> 0.06 ms;
   stock updates do not touch indexed columns, so the write cost is negligible). `price_desc` now
   breaks ties with `id DESC` so SQLite can walk this index backwards without a sort.
2. `COUNT` no longer joins `categories` and `users` (10x cheaper, and it runs on every list page).

`test/integration/query-plans.test.js` fails if a listing falls back to a temp sort or a full scan,
or if the count gets a JOIN again. Existing databases get the new index on the next start (`sync`
adds missing indexes).

## 5. Known limits

- One API instance (in-process write lock, in-process dispatcher, in-memory login rate limit).
- The login rate limiter keys on `req.ip`; behind a reverse proxy every client would share the
  proxy's address until `trust proxy` is configured.
- `LIKE '%q%'` search and `lower(title)` sorting are linear in the number of active products.
