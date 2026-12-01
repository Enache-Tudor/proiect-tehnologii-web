import { describe, it, expect } from 'vitest';
import {
  createSupplierClient,
  SupplierError,
} from '../../src/modules/integration/supplierClient.js';

const call = {
  idempotencyKey: 'place-order-7',
  orderRef: '7',
  items: [{ sku: 'P-1', qty: 2 }],
  callbackUrl: 'http://api/cb',
};
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const client = (fetchImpl, timeoutMs = 200) =>
  createSupplierClient({ baseUrl: 'http://supplier', timeoutMs, fetchImpl });
const failure = (p) =>
  p.then(
    () => null,
    (e) => e,
  );

describe('supplierClient', () => {
  it('U-SC-01: 202 -> supplierOrderId; sends the Idempotency-Key header and the JSON body', async () => {
    let seen;
    const c = client(async (url, init) => {
      seen = { url, init };
      return json(202, { supplierOrderId: 'SUP-9' });
    });
    expect(await c.placeOrder(call)).toEqual({
      supplierOrderId: 'SUP-9',
      status: 202,
      duplicate: false,
    });
    expect(seen.url).toBe('http://supplier/supplier/orders');
    expect(seen.init.method).toBe('POST');
    expect(seen.init.headers['idempotency-key']).toBe('place-order-7');
    expect(JSON.parse(seen.init.body)).toEqual({
      orderRef: '7',
      items: [{ sku: 'P-1', qty: 2 }],
      callbackUrl: 'http://api/cb',
    });
  });

  it('200 duplicate replay is a success', async () => {
    const c = client(async () => json(200, { supplierOrderId: 'SUP-9', duplicate: true }));
    expect(await c.placeOrder(call)).toMatchObject({
      supplierOrderId: 'SUP-9',
      status: 200,
      duplicate: true,
    });
  });

  it('U-SC-01: 429 is retryable and carries Retry-After in ms', async () => {
    const err = await failure(
      client(async () => json(429, {}, { 'retry-after': '2' })).placeOrder(call),
    );
    expect(err).toBeInstanceOf(SupplierError);
    expect(err).toMatchObject({
      kind: 'RATE_LIMITED',
      retryable: true,
      status: 429,
      retryAfterMs: 2000,
    });
    const noHeader = await failure(client(async () => json(429, {})).placeOrder(call));
    expect(noHeader.retryAfterMs).toBeNull();
  });

  it('U-SC-01: 5xx retryable; other 4xx not retryable', async () => {
    for (const status of [500, 502, 503]) {
      const err = await failure(client(async () => json(status, {})).placeOrder(call));
      expect(err).toMatchObject({ kind: 'SERVER_ERROR', retryable: true, status });
    }
    for (const status of [400, 401, 404, 422]) {
      const err = await failure(client(async () => json(status, {})).placeOrder(call));
      expect(err).toMatchObject({ kind: 'REJECTED', retryable: false, status });
    }
  });

  it('2xx without a valid supplierOrderId -> BAD_RESPONSE (not retryable)', async () => {
    for (const make of [
      () => json(202, {}),
      () => json(202, { supplierOrderId: 42 }),
      () => json(202, { supplierOrderId: '' }),
      () => json(202, { supplierOrderId: 'x'.repeat(101) }),
      () => new Response('not json', { status: 202 }),
      () => new Response(null, { status: 204 }),
    ]) {
      const err = await failure(client(async () => make()).placeOrder(call));
      expect(err).toMatchObject({ kind: 'BAD_RESPONSE', retryable: false });
    }
  });

  it('network errors -> NETWORK (retryable)', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNREFUSED' },
    });
    const err = await failure(client(async () => Promise.reject(refused)).placeOrder(call));
    expect(err).toMatchObject({ kind: 'NETWORK', retryable: true });
    expect(err.message).toContain('ECONNREFUSED');
  });

  it('U-SC-01: abort -> TIMEOUT (retryable), whether fetch honours the signal or not', async () => {
    const honours = (_url, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        );
      });
    const a = await failure(client(honours, 30).placeOrder(call));
    expect(a).toMatchObject({ kind: 'TIMEOUT', retryable: true });

    const ignores = () => new Promise(() => {}); // never settles
    const started = Date.now();
    const b = await failure(client(ignores, 30).placeOrder(call));
    expect(b).toMatchObject({ kind: 'TIMEOUT', retryable: true });
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('the deadline also covers reading the body (headers arrive, body stalls)', async () => {
    const stalled = async () =>
      new Response(
        new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"supp')) }),
        { status: 202 },
      );
    const err = await failure(client(stalled, 40).placeOrder(call));
    expect(err).toMatchObject({ kind: 'TIMEOUT', retryable: true });
  });
});
