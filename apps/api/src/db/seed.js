import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { faker } from '@faker-js/faker';
import { loadConfig } from '../config.js';
import { createDatabase } from './database.js';
import { syncSchema } from './schema.js';
import { seedOrders } from './seedOrders.js';

export const SEED_PASSWORDS = {
  ADMIN: 'Admin123!',
  SELLER: 'Seller123!',
  CUSTOMER: 'Customer123!',
};

export const CATEGORY_NAMES = [
  'Electronics',
  'Home',
  'Garden',
  'Fashion',
  'Beauty',
  'Sports',
  'Toys',
  'Books',
  'Music',
  'Automotive',
  'Pets',
  'Office',
  'Tools',
  'Kitchen',
  'Health',
  'Baby',
  'Grocery',
  'Jewelry',
  'Outdoor',
  'Games',
];

const DAY_MS = 86_400_000;
const chunk = (arr, size) =>
  Array.from({ length: Math.ceil(arr.length / size) }, (_, i) =>
    arr.slice(i * size, (i + 1) * size),
  );

// Deterministic: same `seed` => same data. Recreates the schema (force).
export async function runSeed({
  storage,
  seed = 42,
  productCount = 600,
  now = new Date(),
  log = () => {},
} = {}) {
  faker.seed(seed);
  faker.setDefaultRefDate(now);
  const db = await createDatabase({ storage });
  try {
    await syncSchema(db.sequelize, { force: true });
    const { User, Category, Product } = db.models;

    // bcrypt once per role; every user of a role shares the hash.
    const hashes = {};
    for (const [role, pwd] of Object.entries(SEED_PASSWORDS))
      hashes[role] = await bcrypt.hash(pwd, 10);

    const userRows = [
      { email: 'admin@example.com', passwordHash: hashes.ADMIN, name: 'Admin', role: 'ADMIN' },
      ...Array.from({ length: 5 }, (_, i) => ({
        email: `seller${i + 1}@example.com`,
        passwordHash: hashes.SELLER,
        name: faker.person.fullName(),
        role: 'SELLER',
        shopName: faker.company.name().slice(0, 100),
      })),
      ...Array.from({ length: 30 }, (_, i) => ({
        email: `customer${i + 1}@example.com`,
        passwordHash: hashes.CUSTOMER,
        name: faker.person.fullName(),
        role: 'CUSTOMER',
      })),
    ];

    await db.withTransaction(async (transaction) => {
      await User.bulkCreate(userRows, { transaction });
      await Category.bulkCreate(
        CATEGORY_NAMES.map((name) => ({ name })),
        { transaction },
      );
    });

    const sellers = await User.findAll({ where: { role: 'SELLER' }, order: [['id', 'ASC']] });
    const categories = await Category.findAll({ order: [['id', 'ASC']] });

    const products = Array.from({ length: productCount }, () => ({
      sellerId: faker.helpers.arrayElement(sellers).id,
      categoryId: faker.helpers.arrayElement(categories).id,
      title: faker.commerce.productName(),
      description: faker.commerce.productDescription(),
      priceCents: faker.number.int({ min: 199, max: 499_999 }),
      stock:
        faker.helpers.weightedArrayElement([
          { weight: 5, value: 0 },
          { weight: 95, value: null },
        ]) ?? faker.number.int({ min: 1, max: 200 }),
      status: faker.helpers.weightedArrayElement([
        { weight: 5, value: 'ARCHIVED' },
        { weight: 95, value: 'ACTIVE' },
      ]),
      createdAt: new Date(now.getTime() - faker.number.int({ min: 0, max: 180 * DAY_MS })),
    }));
    await db.withTransaction(async (transaction) => {
      for (const part of chunk(products, 200)) await Product.bulkCreate(part, { transaction });
    });

    const customers = await User.findAll({ where: { role: 'CUSTOMER' }, order: [['id', 'ASC']] });
    const admin = await User.findOne({ where: { role: 'ADMIN' } });
    const sellable = await Product.findAll({ where: { status: 'ACTIVE' }, order: [['id', 'ASC']] });
    const orders = await seedOrders({ db, faker, now, customers, admin, products: sellable });

    log(
      `Seeded ${userRows.length} users, ${categories.length} categories, ${productCount} products, ${orders} orders`,
    );
    return {
      users: userRows.length,
      categories: categories.length,
      products: productCount,
      orders,
    };
  } finally {
    await db.close();
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const config = loadConfig();
  const started = Date.now();
  await runSeed({
    storage: config.db.storage,
    seed: config.seed,
    productCount: Number.parseInt(process.env.SEED_PRODUCTS ?? '600', 10),
    log: console.log,
  });
  console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s. Accounts:`);
  console.log(`  admin@example.com        / ${SEED_PASSWORDS.ADMIN}`);
  console.log(`  seller1..5@example.com   / ${SEED_PASSWORDS.SELLER}`);
  console.log(`  customer1..30@example.com / ${SEED_PASSWORDS.CUSTOMER}`);
}
