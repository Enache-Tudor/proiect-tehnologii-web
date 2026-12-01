// k6 load test: catalog browsing + cart + checkout, three load levels run back to back.
//
//   k6 run --summary-export=load/results/summary.json load/catalog-and-checkout.k6.js
//
// Prerequisites (see docs/capacity.md for the exact commands):
//   - API in production mode, dispatcher on, supplier simulator running
//   - freshly seeded DB (`npm run seed`); the test consumes stock, re-seed between runs
//
// setup() registers one fresh customer per virtual user (POST /auth/register is not rate limited).
// The seed only has 30 customers: shared by 100 VUs they would share carts, and one VU's checkout
// would empty another's cart (CART_EMPTY races) - that would measure the test, not the API.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

const created = new Counter('checkout_created');
const outOfStock = new Counter('checkout_out_of_stock');

const BASE = __ENV.BASE_URL || 'http://localhost:3000/api/v1';
const USERS = Number(__ENV.USER_COUNT || 100); // >= the largest level, so no two concurrent VUs share a cart
const PASSWORD = 'K6load12345';
const MIN_STOCK = Number(__ENV.MIN_STOCK || 30); // cart/checkout only use products that can really be bought
const STAGE_SECONDS = Number(__ENV.STAGE_SECONDS || 120); // 2 min per level
const GAP_SECONDS = 15; // quiet time between levels so queues drain
const THINK_MAX_S = Number(__ENV.THINK_MAX_S || 0.5); // random think time 0.1..THINK_MAX_S

// LEVELS=100 THINK_MAX_S=0.1 runs a single, maximum-pressure level (saturation probe)
const LEVELS = (__ENV.LEVELS || '10,50,100').split(',').map(Number);

const scenarios = {};
const thresholds = {};
LEVELS.forEach((vus, i) => {
  const name = `level_${vus}`;
  scenarios[name] = {
    executor: 'constant-vus',
    vus,
    duration: `${STAGE_SECONDS}s`,
    startTime: `${i * (STAGE_SECONDS + GAP_SECONDS)}s`,
  };
  // http_req_failed does not count the expected 409 OUT_OF_STOCK (see checkout() below)
  thresholds[`http_req_failed{scenario:${name}}`] = ['rate<0.01'];
  thresholds[`http_req_duration{scenario:${name},kind:catalog}`] = ['p(95)<300'];
  thresholds[`http_req_duration{scenario:${name},kind:checkout}`] = ['p(95)<800'];
});

export const options = {
  scenarios,
  thresholds,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'max'],
};

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const int = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

export function setup() {
  // 1) one customer per VU; the token only ever travels in the session cookie
  const runId = Date.now();
  const cookies = [];
  for (let i = 1; i <= USERS; i++) {
    const res = http.post(
      `${BASE}/auth/register`,
      JSON.stringify({
        email: `k6-${runId}-${i}@example.com`,
        password: PASSWORD,
        name: `K6 ${i}`,
        role: 'CUSTOMER',
      }),
      { headers: JSON_HEADERS, tags: { kind: 'setup' } },
    );
    if (res.status !== 201 || !res.cookies.mp_session) {
      throw new Error(`register failed for user ${i} (HTTP ${res.status}): ${res.body}`);
    }
    cookies.push(res.cookies.mp_session[0].value);
  }

  // 2) all ACTIVE products (public API) + the subset that has enough stock to buy
  const productIds = [];
  const buyableIds = [];
  for (let page = 1; ; page++) {
    const res = http.get(`${BASE}/products?page=${page}&pageSize=100`, { tags: { kind: 'setup' } });
    const body = res.json();
    body.items.forEach((p) => {
      productIds.push(p.id);
      if (p.stock >= MIN_STOCK) buyableIds.push(p.id);
    });
    if (page >= body.totalPages) break;
  }
  const categories = http
    .get(`${BASE}/categories`, { tags: { kind: 'setup' } })
    .json()
    .items.map((c) => c.id);
  return { cookies, productIds, buyableIds, categories };
}

function auth(data) {
  return {
    headers: {
      ...JSON_HEADERS,
      Cookie: `mp_session=${data.cookies[(__VU - 1) % data.cookies.length]}`,
    },
  };
}

// 70%: browse the catalog with random filters, sort order and page
function browse(data) {
  const params = [`page=${int(1, 10)}`, `pageSize=${pick([12, 20, 40])}`];
  params.push(`sort=${pick(['newest', 'price_asc', 'price_desc', 'title_asc'])}`);
  if (Math.random() < 0.4) params.push(`categoryId=${pick(data.categories)}`);
  if (Math.random() < 0.3)
    params.push(`minPrice=${int(100, 20000)}`, `maxPrice=${int(20000, 400000)}`);
  if (Math.random() < 0.3) params.push('inStock=true');
  if (Math.random() < 0.1) params.push(`q=${pick(['steel', 'rustic', 'gold', 'chair', 'soft'])}`);
  const res = http.get(`${BASE}/products?${params.join('&')}`, {
    tags: { kind: 'catalog', name: 'GET /products' },
  });
  check(res, { 'list 200': (r) => r.status === 200 });
}

// 15%: one product page
function detail(data) {
  const res = http.get(`${BASE}/products/${pick(data.productIds)}`, {
    tags: { kind: 'catalog', name: 'GET /products/:id' },
  });
  check(res, { 'detail 200': (r) => r.status === 200 });
}

// 10%: put something in the cart
function cart(data) {
  const res = http.put(
    `${BASE}/cart/items/${pick(data.buyableIds)}`,
    JSON.stringify({ qty: int(1, 3) }),
    {
      ...auth(data),
      tags: { kind: 'cart', name: 'PUT /cart/items/:id' },
    },
  );
  check(res, { 'cart 200': (r) => r.status === 200 });
}

// 5%: start from an empty cart, add two products, check out with a fresh Idempotency-Key.
// 409 (OUT_OF_STOCK) stays a legitimate outcome under load and is not counted as a failure.
function checkout(data) {
  const base = auth(data);
  const cartTags = { kind: 'cart', name: 'cart setup' };
  http.del(`${BASE}/cart`, null, { ...base, tags: cartTags });
  for (let i = 0; i < 2; i++) {
    const prep = http.put(
      `${BASE}/cart/items/${pick(data.buyableIds)}`,
      JSON.stringify({ qty: int(1, 2) }),
      {
        ...base,
        tags: cartTags,
      },
    );
    check(prep, { 'cart 200': (r) => r.status === 200 });
  }

  const params = auth(data);
  params.headers['Idempotency-Key'] = `k6-${__VU}-${__ITER}-${Date.now()}`;
  params.tags = { kind: 'checkout', name: 'POST /orders' };
  params.responseCallback = http.expectedStatuses({ min: 200, max: 399 }, 409);
  const res = http.post(`${BASE}/orders`, null, params);
  check(res, { 'checkout 201 or 409': (r) => r.status === 201 || r.status === 409 });
  // visible in the summary: how many checkouts really created an order
  if (res.status === 201) created.add(1);
  else if (res.status === 409) outOfStock.add(1);
}

export default function (data) {
  const r = Math.random();
  if (r < 0.7) browse(data);
  else if (r < 0.85) detail(data);
  else if (r < 0.95) cart(data);
  else checkout(data);
  sleep(0.1 + Math.random() * (THINK_MAX_S - 0.1));
}
