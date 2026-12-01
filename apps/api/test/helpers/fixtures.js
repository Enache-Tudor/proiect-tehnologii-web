import bcrypt from 'bcryptjs';

export const TEST_PASSWORD = 'Password1';
// Low cost: fixtures must be fast; production cost (10) is exercised by the auth module.
let hashPromise;
const hash = () => (hashPromise ??= bcrypt.hash(TEST_PASSWORD, 4));

let counter = 0;
const next = () => ++counter;

export async function createUser(models, role = 'CUSTOMER', overrides = {}) {
  const n = next();
  return models.User.create({
    email: `${role.toLowerCase()}${n}@example.com`,
    passwordHash: await hash(),
    name: `${role} ${n}`,
    role,
    shopName: role === 'SELLER' ? `Shop ${n}` : null,
    ...overrides,
  });
}

export function createCategory(models, overrides = {}) {
  return models.Category.create({ name: `Category ${next()}`, ...overrides });
}

export async function createProduct(models, overrides = {}) {
  const sellerId = overrides.sellerId ?? (await createUser(models, 'SELLER')).id;
  const categoryId = overrides.categoryId ?? (await createCategory(models)).id;
  return models.Product.create({
    title: `Product ${next()}`,
    description: null,
    priceCents: 1000,
    stock: 10,
    status: 'ACTIVE',
    ...overrides,
    sellerId,
    categoryId,
  });
}

export function addToCart(models, userId, productId, qty = 1) {
  return models.CartItem.create({ userId, productId, qty });
}

// Minimal order straight in the DB (bypasses the service on purpose).
export async function createOrderRow(models, { customerId, status = 'CREATED', ...rest } = {}) {
  const n = next();
  return models.Order.create({
    customerId: customerId ?? (await createUser(models, 'CUSTOMER')).id,
    status,
    totalCents: 1000,
    idempotencyKey: `key-${n}-xxxxxxxx`,
    ...rest,
  });
}
