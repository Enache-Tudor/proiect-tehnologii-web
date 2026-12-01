import { conflict, notFound } from '../../lib/errors.js';

export function createCartService({ models, db }) {
  const { CartItem, Product } = models;

  async function getCart(userId, transaction) {
    const rows = await CartItem.findAll({
      where: { userId },
      include: [{ model: Product, as: 'product' }],
      order: [['productId', 'ASC']],
      transaction,
    });
    const items = rows.map((row) => {
      const p = row.product;
      return {
        productId: p.id,
        title: p.title,
        unitPriceCents: p.priceCents,
        qty: row.qty,
        // an archived product cannot be bought, so nothing is "available"
        available: p.status === 'ACTIVE' ? p.stock : 0,
        lineTotalCents: p.priceCents * row.qty,
        status: p.status,
      };
    });
    return { items, totalCents: items.reduce((sum, i) => sum + i.lineTotalCents, 0) };
  }

  // Absolute set (not additive). Stock is only reported here (`available`); checkout enforces it.
  async function setItem(userId, productId, qty) {
    await db.withTransaction(async (transaction) => {
      const product = await Product.findByPk(productId, { transaction });
      if (!product) throw notFound('Product not found');
      if (product.status !== 'ACTIVE') {
        throw conflict('PRODUCT_UNAVAILABLE', 'Product is not available', [{ productId }]);
      }
      if (product.sellerId === userId) {
        throw conflict('PRODUCT_UNAVAILABLE', 'You cannot buy your own product', [{ productId }]);
      }
      const existing = await CartItem.findOne({ where: { userId, productId }, transaction });
      if (existing) await existing.update({ qty }, { transaction });
      else await CartItem.create({ userId, productId, qty }, { transaction });
    });
    return getCart(userId);
  }

  async function removeItem(userId, productId) {
    await db.withTransaction((transaction) =>
      CartItem.destroy({ where: { userId, productId }, transaction }),
    );
    return getCart(userId);
  }

  async function clear(userId, transaction) {
    await db.withTransaction(
      (tx) => CartItem.destroy({ where: { userId }, transaction: tx }),
      transaction,
    );
  }

  return { getCart, setItem, removeItem, clear };
}
