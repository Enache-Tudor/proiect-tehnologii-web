import { Op, fn, col, literal } from 'sequelize';
import { notFound } from '../../lib/errors.js';
import { offsetOf, paginated } from '../../lib/pagination.js';

// Escape LIKE wildcards in user input; the SQL uses ESCAPE '\'.
const likePattern = (q) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// `id` is always the last sort key so pagination is stable.
const SORTS = {
  newest: [
    ['createdAt', 'DESC'],
    ['id', 'DESC'],
  ],
  price_asc: [
    ['priceCents', 'ASC'],
    ['id', 'ASC'],
  ],
  price_desc: [
    ['priceCents', 'DESC'],
    ['id', 'ASC'],
  ],
  title_asc: [
    [fn('lower', col('Product.title')), 'ASC'],
    ['id', 'ASC'],
  ],
};

export function createCatalogService({ models, db }) {
  const { Product, Category, User } = models;

  const include = [
    { model: Category, as: 'category', attributes: ['id', 'name'] },
    { model: User, as: 'seller', attributes: ['id', 'shopName'] },
  ];

  async function listPublic(f) {
    const and = [{ status: 'ACTIVE' }];
    if (f.categoryId) and.push({ categoryId: f.categoryId });
    if (f.sellerId) and.push({ sellerId: f.sellerId });
    if (f.minPrice !== undefined) and.push({ priceCents: { [Op.gte]: f.minPrice } });
    if (f.maxPrice !== undefined) and.push({ priceCents: { [Op.lte]: f.maxPrice } });
    if (f.inStock) and.push({ stock: { [Op.gt]: 0 } });
    const replacements = {};
    if (f.q) {
      and.push(
        literal(
          `("Product"."title" LIKE :q ESCAPE '\\' OR "Product"."description" LIKE :q ESCAPE '\\')`,
        ),
      );
      replacements.q = likePattern(f.q);
    }
    const { rows, count } = await Product.findAndCountAll({
      where: { [Op.and]: and },
      include,
      order: SORTS[f.sort],
      limit: f.pageSize,
      offset: offsetOf(f),
      replacements,
    });
    return paginated(rows, { page: f.page, pageSize: f.pageSize, total: count });
  }

  async function getPublic(id) {
    const product = await Product.findOne({ where: { id, status: 'ACTIVE' }, include });
    if (!product) throw notFound('Product not found');
    return product;
  }

  // ---- seller: every query is filtered by sellerId (absent or foreign => 404) ----

  async function listForSeller(sellerId, { status, page, pageSize }) {
    const where = { sellerId, ...(status ? { status } : {}) };
    const { rows, count } = await Product.findAndCountAll({
      where,
      include,
      order: SORTS.newest,
      limit: pageSize,
      offset: offsetOf({ page, pageSize }),
    });
    return paginated(rows, { page, pageSize, total: count });
  }

  async function getForSeller(sellerId, id) {
    const product = await Product.findOne({ where: { id, sellerId }, include });
    if (!product) throw notFound('Product not found');
    return product;
  }

  async function assertCategory(categoryId, transaction) {
    if (!(await Category.findByPk(categoryId, { transaction }))) {
      throw notFound('Category not found');
    }
  }

  async function create(sellerId, data) {
    return db.withTransaction(async (transaction) => {
      await assertCategory(data.categoryId, transaction);
      const product = await Product.create(
        { ...data, description: data.description ?? null, sellerId, status: 'ACTIVE' },
        { transaction },
      );
      return Product.findByPk(product.id, { include, transaction });
    });
  }

  async function update(sellerId, id, data) {
    return db.withTransaction(async (transaction) => {
      if (data.categoryId !== undefined) await assertCategory(data.categoryId, transaction);
      const [n] = await Product.update(data, { where: { id, sellerId }, transaction });
      if (n !== 1) throw notFound('Product not found');
      return Product.findByPk(id, { include, transaction });
    });
  }

  // DELETE archives; rows are never physically removed (orders reference products).
  async function archive(sellerId, id) {
    return db.withTransaction(async (transaction) => {
      const [n] = await Product.update(
        { status: 'ARCHIVED' },
        { where: { id, sellerId }, transaction },
      );
      if (n !== 1) throw notFound('Product not found');
    });
  }

  return { listPublic, getPublic, listForSeller, getForSeller, create, update, archive };
}
