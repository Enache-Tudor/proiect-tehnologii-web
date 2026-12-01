import { DataTypes } from 'sequelize';

// Models + associations. Invariants (CHECKs, state graph, append-only) live in constraints.js.
export function defineModels(sequelize) {
  const base = { underscored: true };
  const id = { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true };

  const User = sequelize.define(
    'User',
    {
      id,
      email: { type: DataTypes.STRING(254), allowNull: false, unique: true },
      passwordHash: { type: DataTypes.STRING(100), allowNull: false },
      name: { type: DataTypes.STRING(100), allowNull: false },
      role: { type: DataTypes.STRING(16), allowNull: false },
      shopName: { type: DataTypes.STRING(100), allowNull: true },
    },
    { ...base, tableName: 'users' },
  );

  const Category = sequelize.define(
    'Category',
    { id, name: { type: DataTypes.STRING(80), allowNull: false, unique: true } },
    { ...base, tableName: 'categories' },
  );

  const Product = sequelize.define(
    'Product',
    {
      id,
      title: { type: DataTypes.STRING(200), allowNull: false },
      description: { type: DataTypes.TEXT, allowNull: true },
      priceCents: { type: DataTypes.INTEGER, allowNull: false },
      stock: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'ACTIVE' },
    },
    {
      ...base,
      tableName: 'products',
      indexes: [
        { fields: ['status', 'category_id', 'price_cents'] },
        { fields: ['status', 'created_at'] },
        // price sort without a category filter (measured: 2.9ms with a temp sort -> 0.06ms)
        { fields: ['status', 'price_cents'] },
        { fields: ['seller_id'] },
      ],
    },
  );

  const CartItem = sequelize.define(
    'CartItem',
    { id, qty: { type: DataTypes.INTEGER, allowNull: false } },
    {
      ...base,
      tableName: 'cart_items',
      indexes: [{ unique: true, fields: ['user_id', 'product_id'] }],
    },
  );

  const Order = sequelize.define(
    'Order',
    {
      id,
      status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'CREATED' },
      totalCents: { type: DataTypes.INTEGER, allowNull: false },
      idempotencyKey: { type: DataTypes.STRING(100), allowNull: false },
      version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      supplierOrderId: { type: DataTypes.STRING(100), allowNull: true },
    },
    {
      ...base,
      tableName: 'orders',
      indexes: [
        { unique: true, fields: ['customer_id', 'idempotency_key'] },
        { fields: ['customer_id', 'status'] },
        { fields: ['status', 'created_at'] },
      ],
    },
  );

  const OrderItem = sequelize.define(
    'OrderItem',
    {
      id,
      titleSnapshot: { type: DataTypes.STRING(200), allowNull: false },
      qty: { type: DataTypes.INTEGER, allowNull: false },
      unitPriceCents: { type: DataTypes.INTEGER, allowNull: false },
    },
    {
      ...base,
      tableName: 'order_items',
      indexes: [{ fields: ['order_id'] }, { fields: ['seller_id'] }],
    },
  );

  const OrderStatusHistory = sequelize.define(
    'OrderStatusHistory',
    {
      id,
      fromStatus: { type: DataTypes.STRING(24), allowNull: true },
      toStatus: { type: DataTypes.STRING(24), allowNull: false },
      actorType: { type: DataTypes.STRING(16), allowNull: false },
      actorId: { type: DataTypes.INTEGER, allowNull: true },
      reason: { type: DataTypes.STRING(500), allowNull: true },
    },
    {
      ...base,
      tableName: 'order_status_history',
      updatedAt: false,
      indexes: [{ fields: ['order_id'] }],
    },
  );

  const ExternalOperation = sequelize.define(
    'ExternalOperation',
    {
      id,
      type: { type: DataTypes.STRING(32), allowNull: false },
      idempotencyKey: { type: DataTypes.STRING(100), allowNull: false, unique: true },
      status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'PENDING' },
      attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
      nextRetryAt: { type: DataTypes.DATE, allowNull: true },
      lastError: { type: DataTypes.STRING(500), allowNull: true },
      lastStatusCode: { type: DataTypes.INTEGER, allowNull: true },
      externalRef: { type: DataTypes.STRING(100), allowNull: true },
    },
    {
      ...base,
      tableName: 'external_operations',
      indexes: [{ fields: ['status', 'next_retry_at'] }, { fields: ['order_id'] }],
    },
  );

  const InboundEvent = sequelize.define(
    'InboundEvent',
    {
      id,
      eventId: { type: DataTypes.STRING(100), allowNull: false, unique: true },
      type: { type: DataTypes.STRING(32), allowNull: false },
      outcome: { type: DataTypes.STRING(40), allowNull: false },
      payload: { type: DataTypes.TEXT, allowNull: true },
    },
    { ...base, tableName: 'inbound_events', updatedAt: false },
  );

  // users -> products / orders
  User.hasMany(Product, {
    foreignKey: { name: 'sellerId', allowNull: false },
    as: 'products',
    onDelete: 'RESTRICT',
  });
  Product.belongsTo(User, {
    foreignKey: { name: 'sellerId', allowNull: false },
    as: 'seller',
    onDelete: 'RESTRICT',
  });
  Category.hasMany(Product, {
    foreignKey: { name: 'categoryId', allowNull: false },
    as: 'products',
    onDelete: 'RESTRICT',
  });
  Product.belongsTo(Category, {
    foreignKey: { name: 'categoryId', allowNull: false },
    as: 'category',
    onDelete: 'RESTRICT',
  });

  // cart
  User.hasMany(CartItem, {
    foreignKey: { name: 'userId', allowNull: false },
    as: 'cartItems',
    onDelete: 'CASCADE',
  });
  CartItem.belongsTo(User, {
    foreignKey: { name: 'userId', allowNull: false },
    as: 'user',
    onDelete: 'CASCADE',
  });
  Product.hasMany(CartItem, {
    foreignKey: { name: 'productId', allowNull: false },
    as: 'cartItems',
    onDelete: 'CASCADE',
  });
  CartItem.belongsTo(Product, {
    foreignKey: { name: 'productId', allowNull: false },
    as: 'product',
    onDelete: 'CASCADE',
  });

  // orders
  User.hasMany(Order, {
    foreignKey: { name: 'customerId', allowNull: false },
    as: 'orders',
    onDelete: 'RESTRICT',
  });
  Order.belongsTo(User, {
    foreignKey: { name: 'customerId', allowNull: false },
    as: 'customer',
    onDelete: 'RESTRICT',
  });
  Order.hasMany(OrderItem, {
    foreignKey: { name: 'orderId', allowNull: false },
    as: 'items',
    onDelete: 'CASCADE',
  });
  OrderItem.belongsTo(Order, {
    foreignKey: { name: 'orderId', allowNull: false },
    as: 'order',
    onDelete: 'CASCADE',
  });
  OrderItem.belongsTo(Product, {
    foreignKey: { name: 'productId', allowNull: false },
    as: 'product',
    onDelete: 'RESTRICT',
  });
  OrderItem.belongsTo(User, {
    foreignKey: { name: 'sellerId', allowNull: false },
    as: 'seller',
    onDelete: 'RESTRICT',
  });
  Order.hasMany(OrderStatusHistory, {
    foreignKey: { name: 'orderId', allowNull: false },
    as: 'history',
    onDelete: 'CASCADE',
  });
  OrderStatusHistory.belongsTo(Order, {
    foreignKey: { name: 'orderId', allowNull: false },
    as: 'order',
    onDelete: 'CASCADE',
  });

  // integration
  Order.hasMany(ExternalOperation, {
    foreignKey: { name: 'orderId', allowNull: false },
    as: 'operations',
    onDelete: 'CASCADE',
  });
  ExternalOperation.belongsTo(Order, {
    foreignKey: { name: 'orderId', allowNull: false },
    as: 'order',
    onDelete: 'CASCADE',
  });
  Order.hasMany(InboundEvent, {
    foreignKey: { name: 'orderId', allowNull: true },
    as: 'inboundEvents',
    onDelete: 'SET NULL',
  });
  InboundEvent.belongsTo(Order, {
    foreignKey: { name: 'orderId', allowNull: true },
    as: 'order',
    onDelete: 'SET NULL',
  });

  return {
    User,
    Category,
    Product,
    CartItem,
    Order,
    OrderItem,
    OrderStatusHistory,
    ExternalOperation,
    InboundEvent,
  };
}
