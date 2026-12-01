import { conflict, notFound } from '../../lib/errors.js';

export function createCategoriesService({ models, db }) {
  const { Category, Product } = models;
  const sequelize = db.sequelize;

  // activeOnly: public listing counts what a shopper can see; admin counts everything
  // (deleting a category is blocked by *any* product, archived ones included).
  async function list({ activeOnly }) {
    const where = activeOnly ? "AND p.status = 'ACTIVE'" : '';
    const rows = await Category.findAll({
      attributes: [
        'id',
        'name',
        [
          sequelize.literal(
            `(SELECT COUNT(*) FROM products p WHERE p.category_id = "Category"."id" ${where})`,
          ),
          'productCount',
        ],
      ],
      order: [['name', 'ASC']],
    });
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      productCount: Number(c.get('productCount')),
    }));
  }

  const toDto = (c) => ({ id: c.id, name: c.name });

  async function create({ name }) {
    return db.withTransaction(async (transaction) => {
      if (await Category.findOne({ where: { name }, transaction })) {
        throw conflict('CONFLICT', 'A category with this name already exists');
      }
      return toDto(await Category.create({ name }, { transaction }));
    });
  }

  async function rename(id, { name }) {
    return db.withTransaction(async (transaction) => {
      const category = await Category.findByPk(id, { transaction });
      if (!category) throw notFound('Category not found');
      const clash = await Category.findOne({ where: { name }, transaction });
      if (clash && clash.id !== id) {
        throw conflict('CONFLICT', 'A category with this name already exists');
      }
      await category.update({ name }, { transaction });
      return toDto(category);
    });
  }

  async function remove(id) {
    return db.withTransaction(async (transaction) => {
      const category = await Category.findByPk(id, { transaction });
      if (!category) throw notFound('Category not found');
      const products = await Product.count({ where: { categoryId: id }, transaction });
      if (products > 0) {
        throw conflict('CONFLICT', 'Category still has products', [{ productCount: products }]);
      }
      await category.destroy({ transaction });
    });
  }

  return { list, create, rename, remove };
}
