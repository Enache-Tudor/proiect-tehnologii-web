import { addToCart, createUser } from './fixtures.js';
import { loginAs } from './auth.js';

let n = 0;

// Places a real order through POST /orders. lines: [{ product, qty }]
export async function placeOrder(t, { lines, user, agent } = {}) {
  const customer = user ?? (await createUser(t.models, 'CUSTOMER'));
  const session = agent ?? (await loginAs(t.app, customer));
  for (const { product, qty } of lines) await addToCart(t.models, customer.id, product.id, qty);
  const res = await session
    .post('/api/v1/orders')
    .set('Idempotency-Key', `test-key-${++n}-abcdefgh`);
  if (res.status !== 201) throw new Error(`placeOrder failed: ${res.status} ${res.text}`);
  return { order: res.body, user: customer, agent: session };
}

export const system = (t, id, to) =>
  t.ctx.services.orders.transition(id, to, { actorType: 'SYSTEM' });
export const supplier = (t, id, to) =>
  t.ctx.services.orders.transition(id, to, {
    actorType: 'SUPPLIER',
    reason: 'supplier event evt-test',
  });

// CREATED -> AWAITING_SUPPLIER -> CONFIRMED
export async function confirm(t, id) {
  await system(t, id, 'AWAITING_SUPPLIER');
  await supplier(t, id, 'CONFIRMED');
}
