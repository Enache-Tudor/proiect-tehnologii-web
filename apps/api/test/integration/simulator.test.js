import http from 'node:http';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createSimulator } from '../../../supplier-sim/src/app.js';
import { verifySignature } from '../../src/lib/hmac.js';
import { listen, stop, waitFor } from '../helpers/ext.js';

const body = (over = {}) => ({
  orderRef: '12',
  items: [{ sku: 'P-1', qty: 2 }],
  callbackUrl: 'http://127.0.0.1:9/cb',
  ...over,
});

describe('supplier simulator', () => {
  let sim;
  let L;
  const post = (path, payload, headers = {}) =>
    fetch(`${L.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(payload ?? {}),
    });
  const order = (key, payload = body()) =>
    post('/supplier/orders', payload, { 'idempotency-key': key });
  const state = () => fetch(`${L.url}/__state`).then((r) => r.json());

  beforeEach(async () => {
    sim = createSimulator({ webhookSecret: 's', callbackDelayMs: 5, callbackRetryBaseMs: 5 });
    L = await listen(sim.app);
    await post('/__faults', { autoProgress: false });
  });
  afterEach(async () => {
    await sim.idle();
    await stop(L.server);
  });

  it('refuses to start without a webhook secret', () => {
    expect(() => createSimulator({})).toThrow(/webhookSecret/);
  });

  it('validates the request: Idempotency-Key and body', async () => {
    expect((await post('/supplier/orders', body())).status).toBe(400);
    for (const bad of [
      {},
      body({ orderRef: '' }),
      body({ items: [] }),
      body({ items: [{ sku: 'a', qty: 0 }] }),
      body({ callbackUrl: 'nope' }),
    ]) {
      const res = await order('k-1', bad);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_request' });
    }
    const malformed = await fetch(`${L.url}/supplier/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'k' },
      body: '{bad',
    });
    expect(malformed.status).toBe(400);
    expect((await state()).requests).toEqual([]); // invalid requests do not consume the fault script
  });

  it('accepts with 202; the same key again -> 200 duplicate, no second record', async () => {
    const first = await order('k-1');
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ supplierOrderId: 'SUP-1' });
    const again = await order('k-1');
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ supplierOrderId: 'SUP-1', duplicate: true });
    const other = await order('k-2');
    expect((await other.json()).supplierOrderId).toBe('SUP-2');
    const s = await state();
    expect(s.orders.map((o) => o.supplierOrderId)).toEqual(['SUP-1', 'SUP-2']);
    expect(s.requests.map((r) => r.fault)).toEqual(['ok', 'ok', 'ok']);
  });

  it('fault script is consumed one entry per request: 500, 429 + Retry-After, 400, then ok', async () => {
    await post('/__faults', { script: ['500', '429', '400'], retryAfterSec: 3 });
    expect((await state()).pendingFaults).toEqual(['500', '429', '400']);
    const r500 = await order('k');
    expect(r500.status).toBe(500);
    const r429 = await order('k');
    expect(r429.status).toBe(429);
    expect(r429.headers.get('retry-after')).toBe('3');
    const r400 = await order('k');
    expect(r400.status).toBe(400);
    expect(await r400.json()).toEqual({ error: 'invalid_request' });
    expect((await order('k')).status).toBe(202);
    const s = await state();
    expect(s.orders).toHaveLength(1); // failed requests recorded nothing
    expect(s.requests.map((r) => r.fault)).toEqual(['500', '429', '400', 'ok']);
    expect(s.pendingFaults).toEqual([]);
  });

  it('"timeout" hangs, then still records the order (the reply is lost, the work is not)', async () => {
    await post('/__faults', { script: ['timeout'], hangMs: 60 });
    const started = Date.now();
    const res = await order('k-t');
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
    expect(res.status).toBe(202);
    expect((await state()).orders).toHaveLength(1);
  });

  it('control endpoints validate input; reset clears everything', async () => {
    expect((await post('/__faults', { script: ['nope'] })).status).toBe(400);
    expect((await post('/__faults', { hangMs: -1 })).status).toBe(400);
    await order('k');
    await post('/__faults', { script: ['500'] });
    await post('/__reset');
    const s = await state();
    expect(s).toEqual({ requests: [], orders: [], pendingFaults: [] });
    expect((await (await order('k')).json()).supplierOrderId).toBe('SUP-1'); // counter restarted
  });

  describe('callbacks', () => {
    let receiver;
    let R;
    let received;
    let failFirst;
    beforeEach(async () => {
      received = [];
      failFirst = 0;
      receiver = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const raw = Buffer.concat(chunks).toString();
          received.push({
            raw,
            signature: req.headers['x-signature'],
            type: req.headers['content-type'],
          });
          if (failFirst > 0) {
            failFirst--;
            res.writeHead(500).end();
          } else res.writeHead(200).end('{}');
        });
      });
      R = await listen(receiver);
    });
    afterEach(() => stop(R.server));

    const accept = async (key = 'k') => {
      const res = await order(key, body({ callbackUrl: `${R.url}/cb` }));
      return (await res.json()).supplierOrderId;
    };

    it('auto progress sends CONFIRMED, SHIPPED, DELIVERED in order, signed with HMAC-SHA256 of the raw body', async () => {
      await post('/__faults', { autoProgress: true });
      const id = await accept();
      await sim.idle();
      expect(received.map((r) => JSON.parse(r.raw).type)).toEqual([
        'CONFIRMED',
        'SHIPPED',
        'DELIVERED',
      ]);
      for (const r of received) {
        expect(verifySignature(r.raw, r.signature, 's')).toBe(true);
        expect(verifySignature(r.raw, r.signature, 'other')).toBe(false);
        expect(r.type).toBe('application/json');
        expect(JSON.parse(r.raw)).toMatchObject({
          eventId: expect.stringMatching(/^evt-/),
          orderRef: '12',
          supplierOrderId: id,
          occurredAt: expect.any(String),
        });
      }
    });

    it('rejectNext sends only REJECTED, once', async () => {
      await post('/__faults', { autoProgress: true, rejectNext: true });
      await accept('a');
      await accept('b'); // rejectNext was one-shot
      await sim.idle();
      const types = received.map((r) => JSON.parse(r.raw).type);
      expect(types.filter((t) => t === 'REJECTED')).toHaveLength(1);
      expect(types).toContain('CONFIRMED');
    });

    it('duplicateCallbacks sends every event 3 times with the same eventId', async () => {
      await post('/__faults', { autoProgress: true, duplicateCallbacks: true });
      await accept();
      await sim.idle();
      expect(received).toHaveLength(9);
      const ids = received.map((r) => JSON.parse(r.raw).eventId);
      expect(new Set(ids).size).toBe(3);
    });

    it('a failing receiver is retried (same body, same eventId) up to 5 attempts', async () => {
      failFirst = 2;
      const id = await accept();
      const res = await (
        await post(`/__orders/${id}/events`, { type: 'CONFIRMED', eventId: 'evt-fixed' })
      ).json();
      expect(res).toMatchObject({ eventId: 'evt-fixed', delivered: true, attempts: 3 });
      expect(received).toHaveLength(3);
      expect(new Set(received.map((r) => r.raw)).size).toBe(1);
    });

    it('gives up after 5 failed attempts', async () => {
      failFirst = 99;
      const id = await accept();
      const res = await (await post(`/__orders/${id}/events`, { type: 'SHIPPED' })).json();
      expect(res).toMatchObject({ delivered: false, attempts: 5 });
      expect(received).toHaveLength(5);
    });

    it('survives an unreachable receiver', async () => {
      const id = (
        await (await order('dead', body({ callbackUrl: 'http://127.0.0.1:1/cb' }))).json()
      ).supplierOrderId;
      const res = await (await post(`/__orders/${id}/events`, { type: 'CONFIRMED' })).json();
      expect(res.delivered).toBe(false);
      const o = (await state()).orders.find((x) => x.supplierOrderId === id);
      expect(o.deliveries.every((d) => d.error)).toBe(true);
    });

    it('manual events: unknown order 404, bad type 400', async () => {
      expect((await post('/__orders/SUP-404/events', { type: 'CONFIRMED' })).status).toBe(404);
      const id = await accept();
      expect((await post(`/__orders/${id}/events`, { type: 'EXPLODED' })).status).toBe(400);
    });

    it('/__reset stops chains that are still sending', async () => {
      await post('/__faults', { autoProgress: true, callbackDelayMs: 40 });
      await accept();
      await post('/__reset');
      await sim.idle();
      await waitFor(async () => true);
      expect(received).toEqual([]);
    });
  });
});
