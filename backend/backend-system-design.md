# Backend System Design — Marketplace (Tema 6)

> **Owner backend:** Tudor (exclusiv backend). Frontend-ul (React + Vite) este făcut de colegi și consumă doar contractul API din §11.
> **Pachete arhitecturale obligatorii:** `STA` (fluxuri cu stări) + `EXT` (integrare externă rezilientă).
> **Status:** v1.0 — sursa de adevăr pentru implementare. Înlocuiește secțiunile 5–8 din `arhitectura-si-impartire-echipa.md` acolo unde diferă (în special graful de stări: s-a adăugat `CREATED → FAILED`).

---

## 0. Instrucțiuni pentru agentul de cod (Claude Code)

1. Implementează **pe faze** (§15). La finalul fiecărei faze: toate testele trec, `npm run lint` curat, commit separat cu mesaj descriptiv.
2. **Nu schimba contractul API (§11)** fără să actualizezi și acest document. Frontend-ul lucrează în paralel pe baza lui.
3. Respectă convențiile din §5 fără excepții (format erori, validare, tranzacții, autorizare pe obiect).
4. Graful de stări din §8 se definește **o singură dată**, în `stateMachine.js`. Orice altă parte (service, trigger DB, `allowedTransitions` din răspunsuri) îl derivă de acolo.
5. Fiecare regulă de business critică are cel puțin un test (lista în §13). Scrie testul împreună cu codul, nu după.
6. JavaScript ESM (`"type": "module"`), **fără TypeScript**. Node ≥ 22.
7. Nu introduce dependențe în afara celor din §2 fără să le justifici în commit.
8. Nu loga niciodată: parole, hash-uri, JWT, cookie-uri, secretul HMAC, corpuri întregi de request la auth.

---

## 1. Scop și limite

**Backend-ul livrează:**
- API REST JSON sub `/api/v1` (Express) — tot ce are nevoie SPA-ul.
- Persistență relațională (Sequelize + SQLite) cu invariante protejate **în baza de date**.
- Mașina de stări a comenzii (STA).
- Integrarea cu un furnizor/serviciu de livrare **simulat**, rezilientă la 429 / 500 / timeout / callback duplicat (EXT).
- Simulatorul furnizorului (aplicație Express separată, cu fault-injection determinist).
- Seed reproductibil (≥ 500 produse, ≥ 100 comenzi).
- Teste unitare + integrare + teste de pachet, raport coverage (statement + branch).
- Script de load test k6 (3 niveluri).
- ADR-urile pentru STA și EXT, `docs/packages/STA.md`, `docs/packages/EXT.md`.

**Nu face backend-ul:** UI, E2E Playwright (colegii de front), plăți reale.

---

## 2. Stack și dependențe

| Pachet | Versiune | Rol |
|---|---|---|
| Node.js | ≥ 22 LTS | runtime; folosește `--env-file-if-exists` și `--watch` (fără dotenv/nodemon) |
| `express` | ^5 | HTTP; v5 propagă automat erorile din handler-e async (fără `asyncHandler`) |
| `sequelize` | ^6 | ORM |
| `sqlite3` | ^5 | driver SQLite |
| `zod` | ^3 | validare input |
| `bcryptjs` | ^2.4 | hash parole (pur JS, fără build nativ) |
| `jsonwebtoken` | ^9 | JWT |
| `cookie-parser` | ^1.4 | citire cookie sesiune |
| `helmet` | ^8 | headere de securitate |
| **dev:** `vitest` + `@vitest/coverage-v8` | ^3 | teste + coverage statement/branch |
| **dev:** `supertest` | ^7 | teste HTTP |
| **dev:** `@faker-js/faker` | ^9 | seed determinist |
| **dev:** `eslint` + `prettier` | latest | stil |
| **dev:** `concurrently` (root) | ^9 | pornește API + simulator |

---

## 3. Structura repo-ului (partea de backend)

```
marketplace/
├─ package.json                  # npm workspaces: ["apps/*"], scripturi root
├─ .env.example
├─ apps/
│  ├─ api/
│  │  ├─ package.json
│  │  ├─ vitest.config.js
│  │  ├─ src/
│  │  │  ├─ server.js            # createDatabase → createContext → createApp → listen + startDispatcher; SIGTERM curat
│  │  │  ├─ app.js               # createApp(ctx): middleware, rute, error handler. NU apelează listen (teste)
│  │  │  ├─ context.js           # createContext({config, db, supplierClient, logger}) → servicii
│  │  │  ├─ config.js            # loadConfig(overrides) din process.env
│  │  │  ├─ db/
│  │  │  │  ├─ database.js       # createDatabase({storage}) + withTransaction (write lock)
│  │  │  │  ├─ models.js         # defineModels(sequelize) + asocieri
│  │  │  │  ├─ constraints.js    # triggere SQLite (CHECK, graf stări, append-only)
│  │  │  │  ├─ schema.js         # syncSchema(sequelize, {force}) = sync + constraints
│  │  │  │  └─ seed.js
│  │  │  ├─ lib/
│  │  │  │  ├─ errors.js         # AppError + helpers
│  │  │  │  ├─ backoff.js        # computeBackoffMs, parseRetryAfter (pure)
│  │  │  │  ├─ hmac.js           # sign, verifySignature (timingSafeEqual)
│  │  │  │  └─ pagination.js
│  │  │  ├─ middleware/
│  │  │  │  ├─ auth.js           # authenticate, requireAuth, requireRole
│  │  │  │  ├─ validate.js       # validate({params, query, body, headers}) → req.valid
│  │  │  │  └─ errorHandler.js   # toAppError + răspuns JSON uniform
│  │  │  └─ modules/
│  │  │     ├─ auth/             # auth.routes.js, auth.service.js, auth.schemas.js
│  │  │     ├─ catalog/          # products + categories (public, seller, admin)
│  │  │     ├─ cart/
│  │  │     ├─ orders/           # stateMachine.js, orders.service.js, stock.service.js, orders.routes.js, orders.serializer.js
│  │  │     └─ integration/      # supplierClient.js, integration.service.js, dispatcher.js, integration.routes.js
│  │  └─ test/
│  │     ├─ helpers/             # testApp.js (DB temporar + app), fixtures.js, auth.js (login → cookie)
│  │     ├─ unit/
│  │     └─ integration/
│  └─ supplier-sim/
│     ├─ package.json
│     └─ src/ app.js (createSimulator) , server.js
├─ load/ catalog-and-checkout.k6.js
└─ docs/ requirements.md, architecture.md, testing.md, capacity.md, ai-usage.md, adr/, packages/
```

Organizare **pe modul de business** (nu pe strat), fiecare modul cu `*.routes.js` (HTTP: validare + apel service + serializare), `*.service.js` (logică, tranzacții), `*.schemas.js` (zod).

**Regulă de dependență:** routes → service → models. Service-urile nu știu de `req`/`res`. Rutele nu accesează modelele direct.

---

## 4. Configurare (`.env.example`)

| Variabilă | Default dev | Note |
|---|---|---|
| `NODE_ENV` | `development` | `production` → cookie `Secure`, `JWT_SECRET` obligatoriu |
| `PORT` | `3000` | |
| `PUBLIC_BASE_URL` | `http://localhost:3000` | baza pentru `callbackUrl` trimis furnizorului |
| `DB_STORAGE` | `./data/dev.sqlite` | creează folderul dacă lipsește |
| `JWT_SECRET` | — | obligatoriu în prod |
| `JWT_TTL` | `2h` | |
| `SUPPLIER_BASE_URL` | `http://localhost:4001` | |
| `SUPPLIER_WEBHOOK_SECRET` | — | același secret în API și simulator |
| `SUPPLIER_TIMEOUT_MS` | `2000` | |
| `SUPPLIER_MAX_ATTEMPTS` | `4` | |
| `SUPPLIER_BASE_DELAY_MS` / `SUPPLIER_MAX_DELAY_MS` | `500` / `8000` | backoff |
| `SUPPLIER_LEASE_MS` | `30000` | operație `IN_PROGRESS` mai veche → recuperată |
| `DISPATCHER_ENABLED` | `true` | `false` în teste (se apelează manual) |
| `DISPATCHER_INTERVAL_MS` | `500` | |
| `STATIC_DIR` | gol | în prod: `../web/dist` → API servește SPA-ul (aceeași origine) |
| `SIM_PORT` | `4001` | |
| `SIM_CALLBACK_DELAY_MS` | `300` | |
| `SEED` | `42` | seed faker |

`loadConfig(overrides)` face merge adânc pe `supplier` și `dispatcher` ca testele să poată suprascrie (ex. `timeoutMs: 300`, `baseDelayMs: 10`).

---

## 5. Convenții obligatorii

### 5.1 Format erori (toate răspunsurile ≠ 2xx)

```json
{ "error": { "code": "OUT_OF_STOCK", "message": "Insufficient stock for product 42", "details": [ { "productId": 42, "requested": 3, "available": 1 } ] } }
```

| HTTP | `code` | Când |
|---|---|---|
| 400 | `VALIDATION_ERROR` | zod a respins input-ul; `details: [{path, message}]` |
| 400 | `CART_EMPTY` | checkout cu coș gol |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` | lipsește header-ul la checkout |
| 401 | `UNAUTHENTICATED` | fără sesiune / token invalid / credențiale greșite (`INVALID_CREDENTIALS`) |
| 401 | `INVALID_SIGNATURE` | callback furnizor cu HMAC invalid |
| 403 | `FORBIDDEN` | rol nepermis |
| 403 | `FORBIDDEN_TRANSITION` | tranziția există, dar actorul nu are voie |
| 404 | `NOT_FOUND` | inclusiv obiect al altui utilizator (nu dezvăluim existența) |
| 409 | `EMAIL_TAKEN`, `CONFLICT` | unicitate |
| 409 | `OUT_OF_STOCK`, `PRODUCT_UNAVAILABLE` | checkout |
| 409 | `INVALID_TRANSITION` | tranziție inexistentă în graf (sau respinsă de trigger-ul DB) |
| 409 | `CONCURRENT_MODIFICATION` | lock optimist pe comandă a eșuat |
| 409 | `ORDER_NOT_READY` | callback de la furnizor înainte ca API-ul să fi confirmat trimiterea |
| 409 | `CONSTRAINT_VIOLATION` | trigger CHECK din DB |
| 500 | `INTERNAL` | orice altceva; mesaj generic, fără stack în răspuns |

`errorHandler` mapează: `AppError` → direct; JSON malformat (`entity.parse.failed`) → 400; `SequelizeUniqueConstraintError` → 409 `CONFLICT`; `SequelizeForeignKeyConstraintError` → 409 `CONFLICT`; mesaj SQLite care conține `INVALID_TRANSITION` → 409; `CHECK_FAILED` → 409 `CONSTRAINT_VIOLATION`; rest → 500 (logat cu `requestId`, fără date sensibile). Rute `/api/*` inexistente → 404 `NOT_FOUND`.

### 5.2 Validare
- Middleware `validate({ params, query, body, headers })` cu scheme zod; rezultatul în `req.valid.{params,query,body,headers}` (în Express 5 `req.query` e read-only).
- Toate ID-urile din path: `z.coerce.number().int().positive()`.
- Scheme `.strict()` pe body (câmpuri necunoscute → 400). Nu se acceptă niciodată `role`, `sellerId`, `customerId`, `status`, `stock` decrementat etc. din body acolo unde serverul le decide.

### 5.3 Tranzacții și concurență (SQLite)
- SQLite are **un singur writer**. Toate scrierile trec prin `db.withTransaction(fn, outerTransaction?)`:
  - dacă primește o tranzacție exterioară → rulează `fn(outer)` direct (compunere fără deadlock);
  - altfel pune `sequelize.transaction(fn)` într-o **coadă in-process** (mutex promise-chain), ca să nu existe `SQLITE_BUSY` între scrieri din același proces.
- Sequelize configurat cu `transactionType: IMMEDIATE` și `retry: { max: 10, match: [/SQLITE_BUSY/] }` (plasă de siguranță pentru procese multiple, ex. seed rulat cu API pornit).
- PRAGMA la pornire: `journal_mode=WAL`, `foreign_keys=ON`.
- **Niciun apel HTTP extern în interiorul unei tranzacții.**
- Teste de concurență: DB **fișier temporar** (nu `:memory:` — Sequelize partajează o singură conexiune pentru memorie și tranzacțiile s-ar amesteca).
- Documentează în ADR-003: lock-ul in-process funcționează doar cu o singură instanță de API; invariantele rămân totuși protejate de update-urile condiționate + triggere chiar și cu mai multe procese.

### 5.4 Autorizare
- `authenticate` (global): citește cookie-ul `mp_session` (sau `Authorization: Bearer` — util pentru k6/teste), pune `req.user = { id, role }`. Token invalid ⇒ anonim, nu eroare.
- `requireAuth`, `requireRole(...roles)` pe rute.
- **Pe obiect:** query-urile sunt filtrate pe proprietar (`where: { id, customerId: req.user.id }`, `where: { id, sellerId: req.user.id }`). Nu se încarcă obiectul și apoi se compară — se filtrează direct în query. Absent ⇒ 404.

### 5.5 Alte convenții
- Bani: **întotdeauna INTEGER în cenți** (`priceCents`, `totalCents`, `unitPriceCents`). Niciun float.
- Date: ISO 8601 UTC în JSON.
- Coloane DB `snake_case` (`underscored: true`), câmpuri JS/JSON `camelCase`. `tableName` explicit pentru fiecare model.
- Fără SQL concatenat cu input de la utilizator. Expresii de tip `stock - :qty` doar cu valori numerice validate (`Number.isSafeInteger`) sau prin `replacements`.
- Răspunsurile trec prin serializere (`toPublicUser`, `toProductDto`, `toOrderDto`) — niciodată modelul brut (să nu scape `passwordHash`).
- Liste paginate: `{ items, page, pageSize, total, totalPages }`.

---

## 6. Model de date

### 6.1 Tabele

**`users`**
| Coloană | Tip | Constrângeri |
|---|---|---|
| id | INTEGER PK autoinc | |
| email | VARCHAR(254) | NOT NULL, UNIQUE, stocat lowercase |
| password_hash | VARCHAR(100) | NOT NULL |
| name | VARCHAR(100) | NOT NULL |
| role | VARCHAR(16) | NOT NULL, ∈ {CUSTOMER, SELLER, ADMIN} (trigger) |
| shop_name | VARCHAR(100) | NULL; obligatoriu pentru SELLER (validare service) |
| created_at, updated_at | DATETIME | |

**`categories`**: id, name VARCHAR(80) NOT NULL UNIQUE, timestamps.

**`products`**
| Coloană | Tip | Constrângeri |
|---|---|---|
| id | INTEGER PK | |
| seller_id | FK users | NOT NULL, ON DELETE RESTRICT |
| category_id | FK categories | NOT NULL, ON DELETE RESTRICT |
| title | VARCHAR(200) | NOT NULL |
| description | TEXT | NULL |
| price_cents | INTEGER | NOT NULL, **≥ 0** (trigger) |
| stock | INTEGER | NOT NULL DEFAULT 0, **≥ 0** (trigger) |
| status | VARCHAR(16) | ∈ {ACTIVE, ARCHIVED}, DEFAULT ACTIVE |
| timestamps | | |
Indexuri: `(status, category_id, price_cents)`, `(status, created_at)`, `(seller_id)`.

**`cart_items`**: id, user_id FK (CASCADE), product_id FK (CASCADE), qty INTEGER **> 0** (trigger), UNIQUE `(user_id, product_id)`.

**`orders`**
| Coloană | Tip | Constrângeri |
|---|---|---|
| id | INTEGER PK | |
| customer_id | FK users | NOT NULL, RESTRICT |
| status | VARCHAR(24) | NOT NULL DEFAULT CREATED, ∈ stări; **tranziții validate de trigger** |
| total_cents | INTEGER | NOT NULL ≥ 0 |
| idempotency_key | VARCHAR(100) | NOT NULL |
| version | INTEGER | NOT NULL DEFAULT 0 (lock optimist) |
| supplier_order_id | VARCHAR(100) | NULL; setat la acceptarea de către furnizor |
| timestamps | | |
Indexuri: **UNIQUE `(customer_id, idempotency_key)`**, `(customer_id, status)`, `(status, created_at)`.

**`order_items`**: id, order_id FK (CASCADE), product_id FK (RESTRICT), seller_id FK (RESTRICT, denormalizat pentru filtrarea comenzilor pe vânzător), title_snapshot, qty > 0, unit_price_cents ≥ 0. Index `(order_id)`, `(seller_id)`.

**`order_status_history`** (append-only): id, order_id, from_status NULL, to_status, actor_type ∈ {CUSTOMER, SELLER, ADMIN, SYSTEM, SUPPLIER}, actor_id NULL, reason VARCHAR(500) NULL, created_at. Index `(order_id)`.

**`external_operations`** (outbox EXT)
| Coloană | Tip | Note |
|---|---|---|
| id | INTEGER PK | |
| order_id | FK orders | |
| type | VARCHAR(32) | `PLACE_ORDER` (extensibil) |
| idempotency_key | VARCHAR(100) | **UNIQUE**; determinist: `place-order-{orderId}` |
| status | VARCHAR(16) | PENDING, IN_PROGRESS, SUCCEEDED, FAILED, SKIPPED |
| attempts | INTEGER | DEFAULT 0 |
| next_retry_at | DATETIME | |
| last_error | VARCHAR(500) | |
| last_status_code | INTEGER | |
| external_ref | VARCHAR(100) | `supplierOrderId` |
| timestamps | | `updated_at` folosit pentru lease |
Index `(status, next_retry_at)`, `(order_id)`.

**`inbound_events`** (dedupe callback-uri): id, **event_id UNIQUE**, order_id NULL (SET NULL), type, outcome VARCHAR(40), payload TEXT, created_at.

### 6.2 Constrângeri în DB (`constraints.js`, rulate după `sync`; triggerele se recreează idempotent: `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER`)

Sequelize nu generează `CHECK` pe SQLite, deci folosim triggere `BEFORE INSERT/UPDATE ... SELECT RAISE(ABORT, '<COD>:<detaliu>')`:

| Trigger | Regulă | Mesaj |
|---|---|---|
| products insert/update | `stock >= 0 AND price_cents >= 0`, `status IN (...)` | `CHECK_FAILED:products` |
| cart_items, order_items insert/update | `qty > 0` | `CHECK_FAILED:qty` |
| users insert/update | `role IN (...)` | `CHECK_FAILED:role` |
| orders insert | `status IN (...)` | `CHECK_FAILED:status` |
| **orders update of status** | dacă `NEW.status <> OLD.status` atunci `OLD.status || '>' || NEW.status` trebuie să fie în lista generată de `allTransitionPairs()` | `INVALID_TRANSITION` |
| order_status_history update/delete | interzis (append-only) | `CHECK_FAILED:append_only` |
| inbound_events update/delete | interzis | `CHECK_FAILED:append_only` |

Trigger-ul de tranziții e **generat din `stateMachine.js`** la fiecare pornire. Astfel invariantul STA e protejat și dacă cineva ocolește service-ul.

Seed-ul inserează comenzi direct în stări finale → trigger-ul pe INSERT verifică doar că starea există, nu calea (calea e scrisă corect în `order_status_history` de seed).

---

## 7. Autentificare și roluri

| Rol | Se poate înregistra singur? | Permisiuni |
|---|---|---|
| CUSTOMER | da | catalog, coș, checkout, comenzile proprii, anulare proprie |
| SELLER | da (cu `shopName`) | CRUD produse proprii, vede comenzile care conțin produsele lui (doar liniile lui) |
| ADMIN | **nu** (doar seed) | categorii, toate comenzile, tranziții administrative, operații de integrare |

- Parole: `bcryptjs`, cost 10; min 8 caractere, cel puțin o literă și o cifră; max 72 bytes.
- Login: răspuns identic (401 `INVALID_CREDENTIALS`) pentru email inexistent și parolă greșită; la email inexistent se face oricum un `compare` cu un hash fictiv (timp constant aproximativ).
- JWT: `{ role }`, `subject = String(userId)`, `expiresIn = JWT_TTL`, HS256.
- Cookie `mp_session`: `httpOnly`, `sameSite: 'lax'`, `secure` în prod, `path: '/'`, `maxAge` = TTL. Logout → `clearCookie`.
- Tokenul **nu** apare în corpul răspunsului.
- CORS: **dezactivat**. Dev: Vite face proxy `/api → :3000`. Prod: API servește SPA-ul din `STATIC_DIR` (aceeași origine). Se documentează în `architecture.md`.
- Rate limiting simplu (opțional, in-memory) pe `/auth/login`: 10 încercări / minut / IP.

---

## 8. Pachetul STA — mașina de stări a comenzii

### 8.1 Graful (sursa de adevăr: `modules/orders/stateMachine.js`)

| Din | În | Actori autorizați | Efecte |
|---|---|---|---|
| — | CREATED | CUSTOMER (checkout) | stoc decrementat, outbox creat |
| CREATED | AWAITING_SUPPLIER | SYSTEM | `supplierOrderId` setat |
| CREATED | FAILED | SYSTEM | stoc eliberat |
| CREATED | CANCELLED | CUSTOMER (propria), ADMIN | stoc eliberat; operația din outbox devine SKIPPED când e preluată |
| AWAITING_SUPPLIER | CONFIRMED | SUPPLIER | |
| AWAITING_SUPPLIER | FAILED | SUPPLIER (callback `REJECTED`) | stoc eliberat |
| AWAITING_SUPPLIER | CANCELLED | CUSTOMER (propria), ADMIN | stoc eliberat |
| CONFIRMED | SHIPPED | SUPPLIER, ADMIN | |
| CONFIRMED | CANCELLED | ADMIN | stoc eliberat |
| SHIPPED | DELIVERED | SUPPLIER, ADMIN | |
| DELIVERED / CANCELLED / FAILED | — | — | terminale |

`SELLER` nu are nicio tranziție (decizie: livrarea e gestionată de furnizor; documentată în ADR).

### 8.2 API-ul modulului (pur)

```js
export const STATUS, ACTOR, ALL_STATUSES, ALL_ACTORS, TRANSITIONS, TERMINAL_STATUSES, STOCK_RELEASING_STATUSES;
export function checkTransition(from, to, actorType)   // → {ok:true} | {ok:false, code:'UNKNOWN_STATUS'|'UNKNOWN_ACTOR'|'INVALID_TRANSITION'|'FORBIDDEN_TRANSITION'}
export function assertTransition(from, to, actorType)  // aruncă AppError 409 INVALID_TRANSITION / 403 FORBIDDEN_TRANSITION / 400
export function allowedTransitions(from, actorType)    // pentru `allowedTransitions` din DTO
export function canActorEverReach(to, actorType)
export function allTransitionPairs()                   // ["CREATED>AWAITING_SUPPLIER", ...] pentru trigger
```

### 8.3 `ordersService.transition(orderId, to, { actorType, actorId, reason, transaction })`

Într-o tranzacție (`withTransaction(fn, transaction)`):
1. Încarcă comanda; lipsă → 404.
2. **Cerere repetată:** dacă `order.status === to` → dacă `canActorEverReach(to, actorType)` returnează `{ order, changed: false }` (200, **fără** rând nou în istoric, **fără** a elibera stocul din nou); altfel 403.
3. `assertTransition(from, to, actorType)`.
4. Update condiționat (lock optimist):
   ```js
   const [n] = await Order.update({ status: to, version: order.version + 1 },
     { where: { id, status: from, version: order.version }, transaction });
   if (n !== 1) throw conflict('CONCURRENT_MODIFICATION', ...);
   ```
5. Insert `order_status_history`.
6. Dacă `to ∈ STOCK_RELEASING_STATUSES` → `stockService.releaseForOrder(orderId, transaction)` (`stock = stock + qty` pentru fiecare linie).
7. Returnează `{ order, changed: true }`.

Răspunsurile HTTP pentru tranziții întorc `200` cu DTO-ul comenzii și `changed: true|false`.

---

## 9. Coș și checkout (invariantul de stoc)

**Semantica stocului:** `products.stock` = disponibil de vânzare. Checkout-ul îl decrementează (rezervare). `CANCELLED`/`FAILED` îl restituie. `CONFIRMED`/`SHIPPED`/`DELIVERED` nu îl mai modifică.

**Coș:**
- `PUT /cart/items/:productId { qty }` = set absolut (1..100). Produsul trebuie să fie `ACTIVE` și al altui vânzător decât utilizatorul (n/a pentru CUSTOMER, dar defensiv). Nu se verifică stocul strict aici (doar se întoarce `available` în DTO); verificarea reală e la checkout.

**`POST /orders` — algoritm:**
1. Header `Idempotency-Key` obligatoriu: `^[A-Za-z0-9_-]{8,100}$` (SPA generează un UUID la intrarea pe pagina de checkout și îl refolosește la retry).
2. Dacă există `Order(customerId, idempotencyKey)` → `200` cu acea comandă (replay). Nu se recalculează nimic.
3. `withTransaction`:
   1. re-verifică cheia (în lock);
   2. încarcă coșul (ordonat după `productId`); gol → 400 `CART_EMPTY`;
   3. pentru fiecare linie: produs inexistent/ARCHIVED → 409 `PRODUCT_UNAVAILABLE`; apoi
      ```js
      const [n] = await Product.update({ stock: literal(`stock - ${qty}`) },
        { where: { id: productId, status: 'ACTIVE', stock: { [Op.gte]: qty } }, transaction });
      if (n !== 1) throw conflict('OUT_OF_STOCK', ..., [{ productId, requested: qty, available }]);
      ```
      (`qty` validat `Number.isSafeInteger && > 0`);
   4. `totalCents = Σ priceCents × qty` (preț citit în tranzacție);
   5. creează `Order(CREATED)`, `OrderItem`-uri (snapshot titlu + preț + sellerId), istoric `null → CREATED` (actor CUSTOMER);
   6. `integrationService.enqueuePlaceOrder(orderId, { transaction })` → `ExternalOperation(PENDING, nextRetryAt = now)`;
   7. golește coșul.
4. `201` cu comanda. Dacă `UniqueConstraintError` pe cheia de idempotență (cursă între procese) → încarcă și întoarce comanda existentă cu `200`.

Orice eroare în pasul 3 → rollback complet (niciun stoc modificat, nicio comandă).

---

## 10. Pachetul EXT — integrarea cu furnizorul

### 10.1 Simulatorul (`apps/supplier-sim`)

`createSimulator({ webhookSecret, callbackDelayMs, fetchImpl, logger })` → `{ app, state, idle() }` (`idle()` așteaptă toate callback-urile în curs — folosit în teste).

**Endpoint-uri publice (contractul „extern”):**

`POST /supplier/orders`
- Header `Idempotency-Key` obligatoriu (altfel 400).
- Body: `{ orderRef: string, items: [{ sku: string, qty: int }], callbackUrl: string }`.
- Comportament normal: `202 { supplierOrderId: "SUP-<n>" }`. Aceeași cheie din nou → `200 { supplierOrderId: <același>, duplicate: true }` (fără a crea alt record, fără callback-uri noi).
- După acceptare (dacă `autoProgress`): trimite pe `callbackUrl`, la `callbackDelayMs` distanță, evenimentele `CONFIRMED → SHIPPED → DELIVERED` (sau doar `REJECTED` dacă `rejectNext`).

**Callback-uri trimise de simulator:**
- `POST {callbackUrl}`, header `X-Signature: hex(HMAC_SHA256(rawBody, webhookSecret))`, `Content-Type: application/json`.
- Body: `{ eventId: "evt-<uuid>", type: "CONFIRMED"|"SHIPPED"|"DELIVERED"|"REJECTED", orderRef, supplierOrderId, occurredAt }`.
- **Retry al livrării callback-ului:** la răspuns non-2xx sau eroare de rețea, reîncearcă de max 5 ori (200 ms × încercare). Evenimentele unei comenzi se trimit **secvențial** (următorul doar după ce precedentul a primit 2xx sau a epuizat reîncercările).
- Dacă `duplicateCallbacks: true` → fiecare eveniment se trimite de 3 ori cu **același `eventId`**.

**Endpoint-uri de control (doar pentru teste/demo):**

| Endpoint | Body | Efect |
|---|---|---|
| `POST /__faults` | `{ script: ["500","429","timeout","400","ok"], retryAfterSec, hangMs, duplicateCallbacks, callbackDelayMs, autoProgress, rejectNext }` | configurează; `script` e o coadă consumată câte un element per request la `/supplier/orders` (gol = `ok`) |
| `POST /__reset` | — | golește starea |
| `GET /__state` | — | `{ requests: [{key, fault, at}], orders: [...], pendingFaults }` |
| `POST /__orders/:supplierOrderId/events` | `{ type, eventId? }` | trimite manual un callback (pentru teste deterministe cu `autoProgress:false`; `eventId` explicit permite duplicate controlate) |

**Semantica fault-urilor (deterministă):**
- `429` → `429` + `Retry-After: <retryAfterSec>`, nimic înregistrat.
- `500` → `500`, nimic înregistrat.
- `400` → `400 { error: "invalid_request" }` (eroare **nereîncercabilă**).
- `timeout` → așteaptă `hangMs` (default 3000, > timeout-ul clientului), **apoi procesează normal** (înregistrează comanda). Scenariul realist „request-ul a ajuns, răspunsul nu” → reîncercarea cu aceeași cheie trebuie să nu creeze dublură.
- `ok` → normal.

### 10.2 Clientul (`integration/supplierClient.js`)

```js
createSupplierClient({ baseUrl, timeoutMs, fetchImpl = fetch })
  .placeOrder({ idempotencyKey, orderRef, items, callbackUrl })  // → { supplierOrderId }
```
- `AbortController` cu `timeoutMs` care acoperă și citirea body-ului.
- Clasifică rezultatul în `SupplierError { kind, retryable, status, retryAfterMs }`:

| Rezultat | kind | retryable |
|---|---|---|
| 200/202 | — | (succes) |
| abort | `TIMEOUT` | da |
| eroare rețea (ECONNREFUSED etc.) | `NETWORK` | da |
| 429 | `RATE_LIMITED` (+ `retryAfterMs` din header) | da |
| 5xx | `SERVER_ERROR` | da |
| alt 4xx | `REJECTED` | **nu** |
| 2xx fără `supplierOrderId` valid | `BAD_RESPONSE` | nu |

- Clientul **nu** face retry în buclă: o invocare = o încercare. Retry-ul e decis de dispatcher, persistent (vezi 10.3).

`lib/backoff.js`:
- `computeBackoffMs(attempt, { baseDelayMs, maxDelayMs, retryAfterMs, random })` = equal jitter: `exp = min(max, base × 2^(attempt-1))`; `delay = exp/2 + random()×exp/2`; dacă `retryAfterMs > delay` → `min(retryAfterMs, maxDelayMs)`.
- `parseRetryAfter(value, now)` — secunde sau dată HTTP → ms | null.

### 10.3 Outbox + dispatcher

`integrationService`:
- `enqueuePlaceOrder(orderId, { transaction })` — creează `ExternalOperation` cu cheie deterministă `place-order-{orderId}` (UNIQUE ⇒ imposibil de pus de două ori).
- `processDueOperations({ now = new Date(), limit })` — ia `PENDING` cu `nextRetryAt <= now`, ordonat după `nextRetryAt`, și le procesează **secvențial**.
- `processOperation(opId, { now })`:
  1. **Claim** (tranzacție): op trebuie să fie `PENDING`. Dacă comanda nu mai e `CREATED` (ex. anulată) → op `SKIPPED`, `lastError = "order is <status>"`, stop. Altfel update condiționat `PENDING → IN_PROGRESS`, `attempts += 1`.
  2. **Apel extern** (în afara tranzacției): `supplierClient.placeOrder({ idempotencyKey: op.idempotencyKey, orderRef: String(orderId), items: [{sku: "P-<productId>", qty}], callbackUrl: PUBLIC_BASE_URL + "/api/v1/integrations/supplier/callbacks" })`.
  3. **Succes** (tranzacție): op `SUCCEEDED`, `externalRef = supplierOrderId`; dacă comanda e încă `CREATED` → `orders.supplierOrderId = ...` și `transition(CREATED → AWAITING_SUPPLIER, SYSTEM)`. Dacă între timp a fost anulată → nu se schimbă comanda; se loghează (limitare documentată: nu trimitem „cancel” la furnizor).
  4. **Eroare reîncercabilă și `attempts < maxAttempts`**: op `PENDING`, `nextRetryAt = now + computeBackoffMs(attempts, ...)`, `lastError`, `lastStatusCode`.
  5. **Eroare nereîncercabilă sau `attempts >= maxAttempts`** (tranzacție): op `FAILED`; dacă comanda e `CREATED` → `transition(CREATED → FAILED, SYSTEM, reason)` (care eliberează stocul).
- `recoverStale({ now })` — op-urile `IN_PROGRESS` cu `updatedAt < now - leaseMs` revin la `PENDING` cu `nextRetryAt = now` (procesul a murit în timpul apelului; retrimiterea e sigură datorită cheii de idempotență).
- `retryNow(opId)` (admin) — doar pentru op `PENDING`: `nextRetryAt = now`. Op `FAILED` nu se poate reporni (comanda e deja terminală) → 409.

`dispatcher.js`:
```js
startDispatcher({ integrationService, intervalMs, logger }) → { tick(), stop() }
```
- `setInterval` + flag `running` (fără suprapunerea tick-urilor); `tick = recoverStale() + processDueOperations()`; erorile se loghează, nu opresc dispatcher-ul; `stop()` așteaptă tick-ul curent (folosit la SIGTERM).
- Pornit doar în `server.js` și doar dacă `DISPATCHER_ENABLED`. **În teste e oprit** și se apelează direct `processDueOperations({ now })` → teste deterministe, fără sleep-uri.

### 10.4 Callback-uri primite

`POST /api/v1/integrations/supplier/callbacks` — fără autentificare de utilizator.

1. `express.json({ verify: (req, _res, buf) => { req.rawBody = buf } })` păstrează corpul brut.
2. `verifySignature(req.rawBody, req.get('x-signature'), secret)`; invalid → 401 `INVALID_SIGNATURE`, nimic persistat.
3. Validare zod a corpului (vezi 10.1).
4. Mapare tip → stare: `CONFIRMED→CONFIRMED`, `SHIPPED→SHIPPED`, `DELIVERED→DELIVERED`, `REJECTED→FAILED`.
5. Tranzacție:
   1. `InboundEvent` cu același `eventId` există → `200 { received: true, duplicate: true, outcome: <cel salvat> }`. **Nimic altceva.**
   2. Comanda (`id = Number(orderRef)`) lipsește → outcome `UNKNOWN_ORDER`.
   3. `order.supplierOrderId` setat și diferit de cel din eveniment → `MISMATCHED_REFERENCE`.
   4. Comanda e încă `CREATED` (furnizorul a trimis callback-ul înainte să fi înregistrat noi răspunsul 202) → **409 `ORDER_NOT_READY`, evenimentul NU se salvează** ⇒ simulatorul îl retrimite, iar a doua oară va fi procesat.
   5. `order.status === target` → `ALREADY_APPLIED`.
   6. `checkTransition(order.status, target, 'SUPPLIER')` nu e ok → `IGNORED_INVALID_TRANSITION` (ex. comanda a fost anulată; nu mai cerem retrimiterea).
   7. Altfel `ordersService.transition(..., { actorType: 'SUPPLIER', reason: 'supplier event <eventId>', transaction })` → `APPLIED`.
   8. Insert `InboundEvent { eventId, orderId, type, outcome, payload }`.
6. `200 { received: true, duplicate: false, outcome }`.

**Două straturi anti-dublare:** `UNIQUE(event_id)` + update condiționat pe stare. Un `eventId` nou pentru un efect deja aplicat dă `ALREADY_APPLIED` — fără rând nou în istoric.

---

## 11. Contract API (`/api/v1`) — pentru colegii de frontend

Toate request-urile din SPA: `fetch(url, { credentials: 'include' })`. Body JSON. Erori conform §5.1.

### 11.1 DTO-uri

```jsonc
// User
{ "id": 7, "email": "ana@example.com", "name": "Ana", "role": "CUSTOMER", "shopName": null }

// Product (listă și detaliu)
{ "id": 42, "title": "Lamp", "description": "…", "priceCents": 12999, "stock": 8, "status": "ACTIVE",
  "category": { "id": 3, "name": "Home" }, "seller": { "id": 2, "shopName": "Lumina SRL" },
  "createdAt": "2026-12-01T10:00:00.000Z" }

// Cart
{ "items": [ { "productId": 42, "title": "Lamp", "unitPriceCents": 12999, "qty": 2, "available": 8,
               "lineTotalCents": 25998, "status": "ACTIVE" } ],
  "totalCents": 25998 }

// Order (detaliu)
{ "id": 101, "status": "AWAITING_SUPPLIER", "totalCents": 25998, "supplierOrderId": "SUP-17",
  "items": [ { "productId": 42, "title": "Lamp", "qty": 2, "unitPriceCents": 12999, "sellerId": 2 } ],
  "history": [ { "fromStatus": null, "toStatus": "CREATED", "actorType": "CUSTOMER", "reason": null, "at": "…" },
               { "fromStatus": "CREATED", "toStatus": "AWAITING_SUPPLIER", "actorType": "SYSTEM", "reason": null, "at": "…" } ],
  "allowedTransitions": ["CANCELLED"],   // calculat pentru rolul celui care cere
  "isTerminal": false,
  "createdAt": "…", "updatedAt": "…" }
// În liste: fără `history`, cu `itemCount`.

// ExternalOperation (admin)
{ "id": 5, "orderId": 101, "type": "PLACE_ORDER", "status": "PENDING", "attempts": 2,
  "nextRetryAt": "…", "lastError": "rate limited", "lastStatusCode": 429, "externalRef": null, "updatedAt": "…" }
```

### 11.2 Endpoint-uri

**Auth**
| Metodă | Path | Rol | Request | Răspuns |
|---|---|---|---|---|
| POST | `/auth/register` | public | `{ email, password, name, role: "CUSTOMER"\|"SELLER", shopName? }` | `201 { user }` + cookie |
| POST | `/auth/login` | public | `{ email, password }` | `200 { user }` + cookie; 401 `INVALID_CREDENTIALS` |
| POST | `/auth/logout` | orice | — | `204` |
| GET | `/auth/me` | autentificat | — | `200 { user }`; 401 |

**Catalog (public)**
| Metodă | Path | Rol | Request | Răspuns |
|---|---|---|---|---|
| GET | `/categories` | public | — | `200 { items: [{id, name, productCount}] }` |
| GET | `/products` | public | query: `q` (≤100), `categoryId`, `sellerId`, `minPrice`, `maxPrice` (cenți), `inStock` (bool), `sort` = `newest`\|`price_asc`\|`price_desc`\|`title_asc` (default `newest`), `page` (≥1, default 1), `pageSize` (1..100, default 20) | `200` pagină de `Product`; 400 dacă `minPrice > maxPrice` |
| GET | `/products/:id` | public | — | `200 Product` (doar ACTIVE); 404 |

Sortarea are mereu `id` ca al doilea criteriu (ordine stabilă → paginare corectă).

**Vânzător**
| Metodă | Path | Rol | Request | Răspuns |
|---|---|---|---|---|
| GET | `/seller/products` | SELLER | `page, pageSize, status?` | pagină `Product` (inclusiv ARCHIVED) |
| POST | `/seller/products` | SELLER | `{ title, description?, priceCents, stock, categoryId }` | `201 Product`; 400/404 categorie |
| PATCH | `/seller/products/:id` | SELLER (proprietar) | oricare din câmpurile de mai sus + `status` | `200 Product`; 404 dacă nu e al lui |
| DELETE | `/seller/products/:id` | SELLER (proprietar) | — | `204` (arhivare, nu ștergere fizică) |
| GET | `/seller/orders` | SELLER | `status?, page, pageSize` | pagină `Order` cu **doar liniile vânzătorului** |

**Coș**
| Metodă | Path | Rol | Request | Răspuns |
|---|---|---|---|---|
| GET | `/cart` | CUSTOMER | — | `200 Cart` |
| PUT | `/cart/items/:productId` | CUSTOMER | `{ qty: 1..100 }` | `200 Cart`; 404 produs; 409 `PRODUCT_UNAVAILABLE` |
| DELETE | `/cart/items/:productId` | CUSTOMER | — | `200 Cart` |
| DELETE | `/cart` | CUSTOMER | — | `204` |

**Comenzi**
| Metodă | Path | Rol | Request | Răspuns |
|---|---|---|---|---|
| POST | `/orders` | CUSTOMER | header `Idempotency-Key` | `201 Order` (nouă) / `200 Order` (replay); 400 `CART_EMPTY`/`IDEMPOTENCY_KEY_REQUIRED`; 409 `OUT_OF_STOCK`/`PRODUCT_UNAVAILABLE` |
| GET | `/orders` | CUSTOMER | `status?, page, pageSize, sort=newest\|oldest` | pagină `Order` |
| GET | `/orders/:id` | CUSTOMER | — | `200 Order`; 404 dacă nu e a lui |
| POST | `/orders/:id/cancel` | CUSTOMER | `{ reason? }` | `200 { order, changed }`; 409 `INVALID_TRANSITION` |

**Admin** (toate: rol ADMIN)
| Metodă | Path | Rol | Request | Răspuns |
|---|---|---|---|---|
| GET | `/admin/orders` | ADMIN | `status?, customerId?, from?, to?, page, pageSize, sort` | pagină `Order` |
| GET | `/admin/orders/:id` | | — | `Order` + `operations: ExternalOperation[]` + `inboundEvents` |
| POST | `/admin/orders/:id/transitions` | | `{ to, reason (obligatoriu, 3..500) }` | `200 { order, changed }`; 403 `FORBIDDEN_TRANSITION`; 409 `INVALID_TRANSITION` |
| GET/POST | `/admin/categories` | | `{ name }` | `201` / 409 `CONFLICT` |
| PATCH/DELETE | `/admin/categories/:id` | | | DELETE → 409 dacă are produse |
| GET | `/admin/integrations/operations` | | `status?, orderId?, page, pageSize` | pagină `ExternalOperation` |
| POST | `/admin/integrations/operations/:id/retry-now` | | — | `200 ExternalOperation`; 409 dacă nu e PENDING |
| GET | `/admin/integrations/stats` | | — | `{ byStatus: {PENDING: n, …}, avgAttempts, failedLast24h }` |

**Integrare** — `POST /integrations/supplier/callbacks` (HMAC; vezi §10.4).

**Diverse** — `GET /health` → `{ status: "ok", db: "ok", dispatcher: "running"|"disabled" }`.

### 11.3 Note pentru frontend
- După checkout, pagina comenzii face **polling la 2–3 s** pe `GET /orders/:id` cât timp `isTerminal === false`.
- Butoanele de acțiune se afișează **doar** din `allowedTransitions`.
- La 409 `OUT_OF_STOCK`, `details` conține produsele problemă → evidențiere în coș.
- La retry de checkout (timeout de rețea), se trimite **aceeași** `Idempotency-Key`.

---

## 12. Seed (`npm run seed`)

Determinist (`faker.seed(SEED)`), recreează schema (`force: true`), rulează sub 30 s.

| Entitate | Cantitate | Detalii |
|---|---|---|
| Admin | 1 | `admin@example.com` / `Admin123!` |
| Vânzători | 5 | `seller1..5@example.com` / `Seller123!`, `shopName` generat |
| Clienți | 30 | `customer1..30@example.com` / `Customer123!` |
| Categorii | 20 | listă fixă de nume |
| Produse | **600** | preț 199–499 999 cenți, stoc 0–200 (≈5% cu stoc 0, ≈5% ARCHIVED), `createdAt` distribuit pe 180 zile |
| Comenzi | **120** | 1–4 linii; distribuție: CREATED 10, AWAITING_SUPPLIER 10, CONFIRMED 15, SHIPPED 15, DELIVERED 45, CANCELLED 15, FAILED 10 |

Pentru fiecare comandă seed-ul scrie **calea validă completă** în `order_status_history` (generată din `TRANSITIONS`) și `ExternalOperation` coerent (`SUCCEEDED` după acceptare, `FAILED` pentru FAILED, `SKIPPED` pentru CANCELLED din CREATED, `PENDING` pentru CREATED). Hash-ul bcrypt se calculează o dată per rol și se refolosește. La final afișează conturile.

Pentru volum mai mare la load test: `SEED_PRODUCTS=10000 npm run seed`.

---

## 13. Teste

### 13.1 Infrastructură
- **Vitest** (`environment: 'node'`, `pool: 'forks'`), **Supertest** pe `createApp(ctx)`.
- `test/helpers/testApp.js`: `createTestApp({ supplierBaseUrl, configOverrides })` → DB **fișier temporar** în `os.tmpdir()`, `syncSchema(force)`, dispatcher oprit, config de test (`timeoutMs: 300`, `baseDelayMs: 10`, `maxDelayMs: 50`, `maxAttempts: 4`, `webhookSecret: 'test'`), `close()` care închide DB-ul și șterge fișierul.
- `test/helpers/fixtures.js`: `createUser(role)`, `createCategory()`, `createProduct({ stock, priceCents, sellerId })`, `addToCart()`.
- `test/helpers/auth.js`: `loginAs(app, user)` → agent Supertest cu cookie.
- Teste EXT: simulatorul pornit pe port 0 (`app.listen(0)`) cu `PUBLIC_BASE_URL` = URL-ul API-ului de test (API-ul pornit și el pe port 0, pentru că simulatorul trebuie să-i trimită callback-uri reale). Se așteaptă `sim.idle()` înainte de aserții. Închidere cu `server.closeAllConnections()`.
- Coverage: `vitest run --coverage` cu provider `v8`, reportere `text`, `html`, `json-summary`; `include: ['src/**']`, `exclude: ['src/db/seed.js', 'src/server.js']` (justificat în `docs/testing.md`); **thresholds**: statements 70, branches 60.

### 13.2 Teste obligatorii

**Unitare (pure)**
| ID | Ce verifică |
|---|---|
| U-SM-01 | pentru **fiecare** pereche (from, to) × fiecare actor: `checkTransition` = ok exact când e în tabel |
| U-SM-02 | stările terminale nu au tranziții; `allowedTransitions` corect pentru fiecare rol |
| U-SM-03 | `assertTransition` aruncă 409 `INVALID_TRANSITION` / 403 `FORBIDDEN_TRANSITION` / 400 pentru stare necunoscută |
| U-SM-04 | `allTransitionPairs()` are exact numărul de muchii din tabel |
| U-BO-01 | backoff crește exponențial, respectă `maxDelayMs`, jitter în [50%, 100%] (random injectat 0 și 1) |
| U-BO-02 | `Retry-After` mai mare câștigă; `parseRetryAfter` pentru secunde, dată HTTP, valori invalide |
| U-HM-01 | semnătura validă trece; modificată / lungime greșită / lipsă → false |
| U-SC-01 | `supplierClient` cu `fetch` fals: 202 → ok + header `Idempotency-Key` trimis; 429 → retryable cu `retryAfterMs`; 500 → retryable; 400 → non-retryable; abort → `TIMEOUT` |

**Integrare — auth și permisiuni**
| ID | Ce verifică |
|---|---|
| I-AU-01 | register → login → me; cookie `HttpOnly` setat; `passwordHash` nu apare în niciun răspuns |
| I-AU-02 | parolă greșită și email inexistent → același 401 |
| I-AU-03 | email duplicat → 409; înregistrare cu `role: "ADMIN"` → 400 |
| I-AU-04 | input invalid (email, parolă scurtă, câmp necunoscut) → 400 cu `details` |
| I-PE-01 | anonim pe rută protejată → 401; CUSTOMER pe `/seller/*` și `/admin/*` → 403; SELLER pe `/cart` → 403 |
| I-PE-02 | vânzătorul B nu poate citi/modifica/arhiva produsul vânzătorului A → 404 |
| I-PE-03 | clientul B nu poate vedea/anula comanda clientului A → 404 |
| I-PE-04 | vânzătorul vede în `/seller/orders` doar liniile lui |

**Integrare — catalog**
| ID | Ce verifică |
|---|---|
| I-CA-01 | paginare: pagini consecutive fără suprapuneri/lipsuri, `total` corect |
| I-CA-02 | filtre categorie + interval preț + `q` + `inStock`; `minPrice > maxPrice` → 400 |
| I-CA-03 | sortările întorc ordinea corectă; produsele ARCHIVED nu apar public |

**Integrare — checkout și stoc (invariant)**
| ID | Ce verifică |
|---|---|
| I-CO-01 | checkout reușit: 201, stoc decrementat, coș gol, `ExternalOperation PENDING` creat, istoric `→ CREATED` |
| I-CO-02 | aceeași `Idempotency-Key` de 2 ori → a doua oară 200, **același id**, stoc decrementat o singură dată |
| I-CO-03 | fără cheie → 400; coș gol → 400; produs arhivat → 409 și nimic modificat (rollback) |
| I-CO-04 | coș cu 2 produse, al doilea fără stoc → 409 și **primul produs nu a fost decrementat** |
| I-CO-05 | **concurență:** produs cu stoc 5, 20 de clienți diferiți fac checkout simultan (`Promise.all`) → exact 5 × 201, 15 × 409 `OUT_OF_STOCK`, stoc final 0, 5 comenzi în DB |
| I-CO-06 | trigger DB: `Product.update({ stock: -1 })` direct → respins |

**Pachet STA**
| ID | Ce verifică |
|---|---|
| S-01 | client anulează comanda CREATED → CANCELLED, stoc restituit, istoric +1 |
| S-02 | **cerere repetată:** a doua anulare → 200 `changed: false`, stocul restituit **o singură dată**, istoricul nu crește |
| S-03 | admin face CONFIRMED → SHIPPED → DELIVERED; apoi CANCELLED → 409 `INVALID_TRANSITION` |
| S-04 | admin încearcă CREATED → AWAITING_SUPPLIER (doar SYSTEM) → 403 `FORBIDDEN_TRANSITION` |
| S-05 | client încearcă să anuleze comanda CONFIRMED (doar ADMIN) → 403 |
| S-06 | tranziție cu stare necunoscută → 400 |
| S-07 | **concurență pe tranziție:** 10 anulări simultane ale aceleiași comenzi → exact 1 `changed: true`, restul `changed: false` sau 409; stoc restituit o dată |
| S-08 | trigger DB: `Order.update({ status: 'CREATED' })` pe comandă DELIVERED → respins `INVALID_TRANSITION` |
| S-09 | `allowedTransitions` din DTO corespunde rolului celui care cere |
| S-10 | istoricul unei comenzi reconstituie calea completă, în ordine, cu actorii corecți |

**Pachet EXT** (simulator real pe port 0)
| ID | Scenariu | Așteptat |
|---|---|---|
| E-01 | script `["500","429","ok"]` | op `SUCCEEDED`, `attempts = 3`; comanda → AWAITING_SUPPLIER; după `sim.idle()` → DELIVERED |
| E-02 | script `["500","500","500","500"]` (maxAttempts 4) | **exact 4 request-uri** la simulator (retry limitat); op `FAILED`; comanda FAILED; stoc restituit |
| E-03 | `["timeout","ok"]` cu `hangMs` > timeout client | simulatorul are **o singură** comandă înregistrată (aceeași cheie); op `SUCCEEDED`, `attempts = 2` |
| E-04 | `["400"]` | eroare nereîncercabilă: **1 request**, op `FAILED`, comanda FAILED |
| E-05 | `duplicateCallbacks: true` | comanda DELIVERED; istoricul are CONFIRMED, SHIPPED, DELIVERED **o singură dată fiecare**; 3 `InboundEvent`-uri |
| E-06 | callback retrimis manual cu același `eventId` | 200 `duplicate: true`, nimic schimbat |
| E-07 | eveniment nou (alt `eventId`) pentru o stare deja aplicată | `ALREADY_APPLIED`, istoricul nu crește |
| E-08 | semnătură invalidă / lipsă | 401, nimic persistat |
| E-09 | callback CONFIRMED cât comanda e încă CREATED | 409 `ORDER_NOT_READY`, evenimentul nu e salvat; după acceptare, retrimiterea e aplicată |
| E-10 | comanda anulată cât op e PENDING | la procesare op devine `SKIPPED`, **0 request-uri** la simulator |
| E-11 | comanda anulată, apoi vine CONFIRMED | `IGNORED_INVALID_TRANSITION`, comanda rămâne CANCELLED |
| E-12 | op blocat `IN_PROGRESS` cu `updatedAt` vechi | `recoverStale` îl readuce la PENDING; procesarea reușește fără dublură la simulator |
| E-13 | `REJECTED` | AWAITING_SUPPLIER → FAILED, stoc restituit |
| E-14 | 429 cu `Retry-After: 2` | `nextRetryAt - now ≥ min(2000, maxDelayMs)` |

---

## 14. Load test (k6) — `load/catalog-and-checkout.k6.js`

- **Mediu:** se notează CPU, RAM, OS, versiunea Node, dimensiunea DB (în `docs/capacity.md`). API în mod producție (`NODE_ENV=production`), dispatcher activ, simulator cu `callbackDelayMs` mic.
- **Mix:** 70% `GET /products` (filtre și pagini aleatoare), 15% `GET /products/:id`, 10% `PUT /cart/items/:id`, 5% `POST /orders` (`Idempotency-Key` unic pe iterație). Clienții din seed se loghează în `setup()`; scriptul extrage cookie-ul `mp_session` din răspunsul de login și îl trimite ca header `Cookie` la fiecare request (tokenul nu se expune niciodată în body).
- **Trei niveluri:** 10, 50, 100 VU × 2 min fiecare (scenarii separate sau `stages`).
- **Praguri** (obiectiv propus, de validat cu profesorul): `http_req_failed < 1%` (excluzând 409 `OUT_OF_STOCK` așteptat, marcat cu `responseCallback`), `p(95) < 300 ms` pentru catalog, `p(95) < 800 ms` pentru checkout.
- **Raportare:** throughput, p50/p95, rata erorilor, CPU/memorie, capacitate estimată și blocajul probabil (anticipat: lock-ul de scriere SQLite la checkout).

---

## 15. Plan de implementare (ordinea pentru Claude Code)

Fiecare fază = un branch + PR + teste verzi.

**Faza 0 — Fundație (M1)**
- [ ] Workspaces, `.env.example`, ESLint/Prettier, scripturi (`dev`, `start`, `seed`, `test`, `coverage`).
- [ ] `config.js`, `lib/errors.js`, `middleware/{validate,errorHandler}.js`, `app.js`, `server.js` cu `/health`.
- [ ] `db/database.js` (WAL, write lock), `models.js`, `constraints.js`, `schema.js`.
- [ ] `stateMachine.js` + U-SM-01…04.
- [ ] `test/helpers/*`. **Done:** `npm run dev` pornește, `/health` 200, testele unitare verzi.

**Faza 1 — Auth (M1→M2)**
- [ ] register/login/logout/me, `authenticate/requireAuth/requireRole`. Teste I-AU-*, I-PE-01.

**Faza 2 — Catalog (M2)**
- [ ] categorii (public + admin), produse publice cu filtre/sort/paginare, CRUD vânzător. Teste I-CA-*, I-PE-02.
- [ ] `seed.js` (fără comenzi încă).

**Faza 3 — Coș + checkout (M2)**
- [ ] coș, `stockService`, checkout cu idempotență și rezervare atomică (enqueue ca stub care doar creează op-ul). Teste I-CO-*.

**Faza 4 — STA (M2 — primul scenariu de pachet demonstrabil)**
- [ ] `ordersService.transition`, anulare client, tranziții admin, liste client/admin/vânzător, serializer cu `allowedTransitions`. Teste S-*, I-PE-03/04.
- [ ] seed cu comenzi. Raport coverage inițial.

**Faza 5 — EXT (M2→M3)**
- [ ] `supplier-sim` complet (inclusiv endpoint-urile de control).
- [ ] `backoff.js`, `hmac.js`, `supplierClient.js` + U-BO/U-HM/U-SC.
- [ ] `integrationService` (process, recoverStale, retryNow), `dispatcher.js`, callback-uri, rute admin integrare. Teste E-01…E-14.

**Faza 6 — Întărire și performanță (M3)**
- [ ] rate limit login, `helmet`, servire `STATIC_DIR`, shutdown curat.
- [ ] k6 + `docs/capacity.md`; verifică planul de interogare (`EXPLAIN QUERY PLAN`) pentru listarea produselor și notează rezultatul.

**Faza 7 — Documentație (M3)**
- [ ] `docs/adr/ADR-001-state-machine.md`, `ADR-002-external-integration.md`, `ADR-003-sqlite-concurrency.md`.
- [ ] `docs/packages/STA.md`, `docs/packages/EXT.md` (cum se reproduc scenariile: comenzi exacte + rezultate așteptate).
- [ ] `docs/testing.md` (matrice §13 → fișiere de test, excluderi coverage, lacune și riscuri), `docs/architecture.md`.

---

## 16. Schițe ADR (ce trebuie argumentat)

**ADR-001 — Mașina de stări (STA)**
- *Problemă:* comenzile nu trebuie să ajungă în stări ilegale, nici prin cereri repetate, concurente sau ocolirea API-ului.
- *Alternative:* (a) `if`-uri împrăștiate în controllere; (b) bibliotecă (XState); (c) **tabel declarativ + funcție pură + update condiționat + trigger generat din același tabel**.
- *Alegere:* (c) — testabil exhaustiv, o singură sursă de adevăr, protecție la nivel DB; XState e supradimensionat pentru un graf de 7 noduri pe server.
- *Experiment:* testele S-01…S-10 + U-SM-*.
- *Limite:* trigger-ul validează doar perechea de stări, nu și actorul (actorul nu e în tabela `orders`); idempotența cererilor repetate întoarce `changed:false`, nu o eroare.

**ADR-002 — Integrarea externă (EXT)**
- *Problemă:* furnizorul poate da 429/500/timeout și poate retrimite callback-uri.
- *Alternative:* (a) apel sincron în request-ul de checkout cu retry în buclă; (b) retry în memorie în fundal; (c) **outbox persistent + dispatcher + cheie de idempotență deterministă + dedupe pe `eventId`**; (d) coadă externă (Redis/BullMQ).
- *Alegere:* (c) — supraviețuiește restartului, nu blochează utilizatorul, nu cere infrastructură în plus; (d) e nejustificat pentru cerințe.
- *Experiment:* E-01…E-14 cu fault-injection determinist.
- *Limite:* dispatcher-ul rulează într-un singur proces; anularea după acceptare nu e propagată la furnizor; ordinea callback-urilor e presupusă secvențială (eveniment ieșit din ordine → ignorat ca tranziție invalidă).

**ADR-003 — Concurență pe SQLite**
- *Problemă:* scrieri concurente (checkout) pe un SGBD cu un singur writer.
- *Alternative:* PostgreSQL cu `SELECT … FOR UPDATE`; SQLite cu tranzacții DEFERRED (risc de `SQLITE_BUSY`/deadlock la upgrade de lock); **SQLite WAL + IMMEDIATE + coadă de scriere in-process + update condiționat**.
- *Experiment:* I-CO-05, S-07 + load test.
- *Limite:* scrierile sunt serializate (plafon de throughput la checkout, vizibil în k6); o singură instanță de API.

---

## 17. Limitări cunoscute (de trecut în docs)
- O singură instanță de API (lock in-process + dispatcher in-process).
- Fără plăți; fără propagarea anulării la furnizor după acceptare.
- JWT fără revocare server-side (logout șterge doar cookie-ul); TTL scurt compensează.
- Căutarea text e `LIKE` (fără full-text index); acceptabil la 600–10 000 produse, de măsurat în k6.
- Rate limiting in-memory, se resetează la restart.

---

## 18. Ce le dai colegilor de frontend și când

| Când | Ce |
|---|---|
| Ziua 1 | §11 (contractul) „înghețat”; orice schimbare se anunță și se actualizează aici |
| Faza 1 | API pornit local cu auth funcțional + conturile din seed |
| Faza 2 | catalog cu date seed (600 produse) — pot construi listarea și filtrele |
| Faza 4 | comenzi + tranziții — pot construi timeline-ul și panoul admin |
| Faza 5 | `npm run dev` pornește API + simulator; endpoint-urile `/__faults` ale simulatorului pentru panoul de demo |
| Permanent | răspuns de eroare uniform (§5.1) → un singur `api/client.js` în SPA; Vite proxy `/api → :3000` |
