import { createSimulator } from '../../../supplier-sim/src/app.js';
import { sign } from '../../src/lib/hmac.js';
import { createTestApp } from './testApp.js';

export function listen(server) {
  return new Promise((resolve) => {
    const s = server.listen(0, '127.0.0.1', () =>
      resolve({ server: s, url: `http://127.0.0.1:${s.address().port}` }),
    );
  });
}

export async function stop(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

// A real simulator + a real API listening on ephemeral ports (the simulator calls the API back).
export async function createExtEnv({ sim: simOptions = {}, config = {}, listenApi = true } = {}) {
  const sim = createSimulator({
    webhookSecret: 'test',
    callbackDelayMs: 20,
    callbackRetryBaseMs: 50,
    ...simOptions,
  });
  const simL = await listen(sim.app);
  const t = await createTestApp({ supplierBaseUrl: simL.url, configOverrides: config });
  const apiL = listenApi ? await listen(t.app) : null;
  if (apiL) t.ctx.config.publicBaseUrl = apiL.url;

  const control = (path, body) =>
    fetch(`${simL.url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    }).then((r) => r.json());

  return {
    t,
    sim,
    simUrl: simL.url,
    apiUrl: apiL?.url,
    integration: t.ctx.services.integration,
    faults: (body) => control('/__faults', body),
    async close() {
      await sim.idle();
      await stop(simL.server);
      if (apiL) await stop(apiL.server);
      await t.close();
    },
  };
}

// Virtual clock: every call moves 10s forward so backed-off operations become due again.
export function makeClock(start = new Date()) {
  let now = start;
  return () => (now = new Date(now.getTime() + 10_000));
}

// Runs the dispatcher logic until nothing is due any more. Returns all results.
export async function drain(env, { max = 12 } = {}) {
  const next = makeClock();
  const all = [];
  for (let i = 0; i < max; i++) {
    const results = await env.integration.processDueOperations({ now: next() });
    if (results.length === 0) break;
    all.push(...results);
  }
  return all;
}

export async function waitFor(fn, { timeoutMs = 4000, everyMs = 20 } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

let seq = 0;
export const makeEvent = (over = {}) => ({
  eventId: `evt-test-${++seq}`,
  type: 'CONFIRMED',
  orderRef: '1',
  supplierOrderId: 'SUP-1',
  occurredAt: new Date().toISOString(),
  ...over,
});

// POST a callback the way the supplier does: raw JSON body + HMAC of that exact body.
export function postCallback(request, app, event, { secret = 'test', signature, raw } = {}) {
  const body = raw ?? JSON.stringify(event);
  const req = request(app)
    .post('/api/v1/integrations/supplier/callbacks')
    .set('Content-Type', 'application/json');
  const sig = signature === undefined ? sign(body, secret) : signature;
  if (sig !== null) req.set('X-Signature', sig);
  return req.send(body);
}
