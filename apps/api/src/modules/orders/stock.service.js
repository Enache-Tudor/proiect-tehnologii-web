import { Op, literal } from 'sequelize';

const assertQty = (qty) => {
  // qty is interpolated into SQL (`stock - N`): only safe positive integers are allowed.
  if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error(`Invalid quantity: ${qty}`);
};

export function createStockService({ models }) {
  const { Product, OrderItem } = models;

  // Atomic conditional decrement: succeeds only if the product is ACTIVE and has enough stock.
  async function reserve({ productId, qty }, transaction) {
    assertQty(qty);
    const [n] = await Product.update(
      { stock: literal(`stock - ${qty}`) },
      { where: { id: productId, status: 'ACTIVE', stock: { [Op.gte]: qty } }, transaction },
    );
    return n === 1;
  }

  // Gives back what an order reserved (CANCELLED / FAILED). Called exactly once per order by the
  // state machine service, never for a repeated request.
  async function releaseForOrder(orderId, transaction) {
    const items = await OrderItem.findAll({ where: { orderId }, transaction });
    for (const { productId, qty } of items) {
      assertQty(qty);
      await Product.update(
        { stock: literal(`stock + ${qty}`) },
        { where: { id: productId }, transaction },
      );
    }
  }

  return { reserve, releaseForOrder };
}
