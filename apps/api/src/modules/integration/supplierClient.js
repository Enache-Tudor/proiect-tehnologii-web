import { parseRetryAfter } from '../../lib/backoff.js';

export class SupplierError extends Error {
  constructor(kind, message, { retryable, status = null, retryAfterMs = null } = {}) {
    super(message);
    this.name = 'SupplierError';
    this.kind = kind;
    this.retryable = retryable;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

// One call = one attempt. Retrying is the dispatcher's job (persistent, with backoff).
export function createSupplierClient({ baseUrl, timeoutMs, fetchImpl = fetch }) {
  async function placeOrder({ idempotencyKey, orderRef, items, callbackUrl }) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(
          new SupplierError('TIMEOUT', `supplier timed out after ${timeoutMs}ms`, {
            retryable: true,
          }),
        );
      }, timeoutMs);
    });

    // The deadline covers connecting, waiting for headers AND reading the body.
    const exchange = (async () => {
      let res;
      try {
        res = await fetchImpl(`${baseUrl}/supplier/orders`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
          body: JSON.stringify({ orderRef, items, callbackUrl }),
          signal: controller.signal,
        });
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) {
          throw new SupplierError('TIMEOUT', 'supplier request aborted', { retryable: true });
        }
        throw new SupplierError('NETWORK', `network error: ${err?.cause?.code ?? err?.message}`, {
          retryable: true,
        });
      }

      const status = res.status;
      let text = '';
      try {
        text = await res.text();
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) {
          throw new SupplierError('TIMEOUT', 'supplier body read aborted', {
            retryable: true,
            status,
          });
        }
        throw new SupplierError('NETWORK', 'failed reading supplier response', {
          retryable: true,
          status,
        });
      }

      if (status >= 200 && status < 300) {
        let body = null;
        try {
          body = JSON.parse(text);
        } catch {
          /* handled below */
        }
        const id = body?.supplierOrderId;
        if (typeof id !== 'string' || id.length === 0 || id.length > 100) {
          throw new SupplierError(
            'BAD_RESPONSE',
            'supplier answered without a valid supplierOrderId',
            {
              retryable: false,
              status,
            },
          );
        }
        return { supplierOrderId: id, status, duplicate: body.duplicate === true };
      }
      if (status === 429) {
        throw new SupplierError('RATE_LIMITED', 'supplier rate limited the request', {
          retryable: true,
          status,
          retryAfterMs: parseRetryAfter(res.headers.get('retry-after')),
        });
      }
      if (status >= 500) {
        throw new SupplierError('SERVER_ERROR', `supplier error ${status}`, {
          retryable: true,
          status,
        });
      }
      throw new SupplierError('REJECTED', `supplier rejected the request (${status})`, {
        retryable: false,
        status,
      });
    })();

    try {
      return await Promise.race([exchange, timeout]);
    } finally {
      clearTimeout(timer);
      exchange.catch(() => {}); // the loser of the race must not become an unhandled rejection
    }
  }

  return { placeOrder };
}
