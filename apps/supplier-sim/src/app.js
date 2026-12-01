import crypto from 'node:crypto';
import express from 'express';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FAULTS = ['500', '429', 'timeout', '400', 'ok'];
const EVENT_TYPES = ['CONFIRMED', 'SHIPPED', 'DELIVERED', 'REJECTED'];
const MAX_DELIVERY_ATTEMPTS = 5;
const silent = { info() {}, warn() {}, error() {} };

export const sign = (rawBody, secret) =>
  crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

const defaults = () => ({
  script: [],
  retryAfterSec: 1,
  hangMs: 3000,
  duplicateCallbacks: false,
  autoProgress: true,
  rejectNext: false,
});

function validOrderBody(body) {
  const ok =
    body &&
    typeof body.orderRef === 'string' &&
    body.orderRef.length > 0 &&
    typeof body.callbackUrl === 'string' &&
    Array.isArray(body.items) &&
    body.items.length > 0 &&
    body.items.every((i) => typeof i?.sku === 'string' && Number.isInteger(i.qty) && i.qty > 0);
  if (!ok) return false;
  try {
    new URL(body.callbackUrl);
    return true;
  } catch {
    return false;
  }
}

// A fake supplier with deterministic fault injection. Not part of the API process.
export function createSimulator({
  webhookSecret,
  callbackDelayMs = 300,
  callbackRetryBaseMs = 200,
  fetchImpl = fetch,
  logger = silent,
} = {}) {
  if (!webhookSecret) throw new Error('createSimulator: webhookSecret is required');

  const state = {
    requests: [], // { key, fault, at }
    orders: [],
    counter: 0,
    generation: 0, // bumped by /__reset to stop in-flight callback chains
    config: { ...defaults(), callbackDelayMs },
  };
  const byKey = new Map();
  const bySupplierId = new Map();
  const pending = new Set();

  // Every background job is tracked so tests can `await idle()` instead of sleeping.
  function track(promise) {
    pending.add(promise);
    promise.finally(() => pending.delete(promise)).catch(() => {});
    return promise;
  }

  async function idle() {
    while (pending.size) await Promise.allSettled([...pending]);
  }

  const makeEvent = (order, type, eventId) => ({
    eventId,
    type,
    orderRef: order.orderRef,
    supplierOrderId: order.supplierOrderId,
    occurredAt: new Date().toISOString(),
  });

  // One delivery = up to 5 attempts (non-2xx or network error => wait 200ms x attempt, retry).
  async function postCallback(order, event) {
    const raw = JSON.stringify(event);
    const signature = sign(raw, webhookSecret);
    for (let attempt = 1; attempt <= MAX_DELIVERY_ATTEMPTS; attempt++) {
      try {
        const res = await fetchImpl(order.callbackUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-signature': signature },
          body: raw,
          signal: AbortSignal.timeout(2000),
        });
        await res.text().catch(() => {});
        order.deliveries.push({
          eventId: event.eventId,
          type: event.type,
          status: res.status,
          attempt,
        });
        if (res.ok) return { delivered: true, attempts: attempt, status: res.status };
      } catch (err) {
        order.deliveries.push({
          eventId: event.eventId,
          type: event.type,
          error: err.message,
          attempt,
        });
      }
      if (attempt < MAX_DELIVERY_ATTEMPTS) await sleep(callbackRetryBaseMs * attempt);
    }
    logger.warn('callback delivery gave up', { eventId: event.eventId });
    return { delivered: false, attempts: MAX_DELIVERY_ATTEMPTS };
  }

  // Events of one order go out strictly one after the other.
  async function runEvents(order, types, opts, generation) {
    for (const type of types) {
      await sleep(opts.callbackDelayMs);
      if (generation !== state.generation) return;
      const eventId = `evt-${crypto.randomUUID()}`;
      const copies = opts.duplicateCallbacks ? 3 : 1;
      for (let i = 0; i < copies; i++) await postCallback(order, makeEvent(order, type, eventId));
    }
  }

  function accept(key, body) {
    const existing = byKey.get(key);
    if (existing) return { order: existing, duplicate: true };
    const order = {
      key,
      supplierOrderId: `SUP-${++state.counter}`,
      orderRef: body.orderRef,
      items: body.items,
      callbackUrl: body.callbackUrl,
      deliveries: [],
    };
    byKey.set(key, order);
    bySupplierId.set(order.supplierOrderId, order);
    state.orders.push(order);

    const opts = { ...state.config };
    if (opts.autoProgress) {
      const types = opts.rejectNext ? ['REJECTED'] : ['CONFIRMED', 'SHIPPED', 'DELIVERED'];
      if (opts.rejectNext) state.config.rejectNext = false; // one-shot
      track(runEvents(order, types, opts, state.generation));
    }
    return { order, duplicate: false };
  }

  const app = express();
  app.use(express.json());

  app.post('/supplier/orders', async (req, res) => {
    const key = req.get('idempotency-key');
    if (!key) return res.status(400).json({ error: 'missing_idempotency_key' });
    if (!validOrderBody(req.body)) return res.status(400).json({ error: 'invalid_request' });

    const fault = state.config.script.shift() ?? 'ok';
    state.requests.push({ key, fault, at: new Date().toISOString() });

    if (fault === '429') {
      res.set('Retry-After', String(state.config.retryAfterSec));
      return res.status(429).json({ error: 'rate_limited' });
    }
    if (fault === '500') return res.status(500).json({ error: 'internal_error' });
    if (fault === '400') return res.status(400).json({ error: 'invalid_request' });
    // "the request arrived but the answer did not": hang, then process normally.
    if (fault === 'timeout') await track(sleep(state.config.hangMs));

    const { order, duplicate } = accept(key, req.body);
    if (duplicate)
      return res.status(200).json({ supplierOrderId: order.supplierOrderId, duplicate: true });
    res.status(202).json({ supplierOrderId: order.supplierOrderId });
  });

  // ---- control endpoints (tests / demo only) ----

  app.post('/__faults', (req, res) => {
    const b = req.body ?? {};
    if (
      b.script !== undefined &&
      !(Array.isArray(b.script) && b.script.every((f) => FAULTS.includes(f)))
    ) {
      return res.status(400).json({ error: 'invalid_script', allowed: FAULTS });
    }
    const c = state.config;
    if (b.script !== undefined) c.script = [...b.script];
    for (const k of ['retryAfterSec', 'hangMs', 'callbackDelayMs']) {
      if (b[k] !== undefined) {
        if (!Number.isFinite(b[k]) || b[k] < 0)
          return res.status(400).json({ error: `invalid_${k}` });
        c[k] = b[k];
      }
    }
    for (const k of ['duplicateCallbacks', 'autoProgress', 'rejectNext']) {
      if (b[k] !== undefined) c[k] = Boolean(b[k]);
    }
    res.json({ ...c, script: [...c.script] });
  });

  app.post('/__reset', (_req, res) => {
    state.generation += 1;
    state.requests.length = 0;
    state.orders.length = 0;
    state.counter = 0;
    byKey.clear();
    bySupplierId.clear();
    state.config = { ...defaults(), callbackDelayMs };
    res.json({ ok: true });
  });

  app.get('/__state', (_req, res) => {
    res.json({
      requests: state.requests,
      orders: state.orders,
      pendingFaults: [...state.config.script],
    });
  });

  app.post('/__orders/:supplierOrderId/events', async (req, res) => {
    const order = bySupplierId.get(req.params.supplierOrderId);
    if (!order) return res.status(404).json({ error: 'unknown_order' });
    const { type, eventId } = req.body ?? {};
    if (!EVENT_TYPES.includes(type))
      return res.status(400).json({ error: 'invalid_type', allowed: EVENT_TYPES });
    const id = typeof eventId === 'string' && eventId ? eventId : `evt-${crypto.randomUUID()}`;
    const result = await track(postCallback(order, makeEvent(order, type, id)));
    res.json({ eventId: id, ...result });
  });

  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed')
      return res.status(400).json({ error: 'invalid_request' });
    logger.error('simulator error', { error: err?.message });
    res.status(500).json({ error: 'internal_error' });
  });

  return { app, state, idle };
}
