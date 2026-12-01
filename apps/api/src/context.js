// Composition root: wires config, DB, outbound clients and services together.
import { createAuthService } from './modules/auth/auth.service.js';
import { createCatalogService } from './modules/catalog/catalog.service.js';
import { createCartService } from './modules/cart/cart.service.js';
import { createIntegrationService } from './modules/integration/integration.service.js';
import { createSupplierClient } from './modules/integration/supplierClient.js';
import { createOrdersService } from './modules/orders/orders.service.js';
import { createOrdersQueries } from './modules/orders/orders.queries.js';
import { createStockService } from './modules/orders/stock.service.js';
import { createCategoriesService } from './modules/catalog/categories.service.js';

export function createContext({ config, db, supplierClient = null, logger }) {
  const ctx = {
    config,
    db,
    models: db.models,
    logger,
    supplierClient:
      supplierClient ??
      createSupplierClient({
        baseUrl: config.supplier.baseUrl,
        timeoutMs: config.supplier.timeoutMs,
      }),
    dispatcher: null, // set by server.js when the dispatcher is started
    services: {},
  };
  ctx.services.auth = createAuthService({ models: ctx.models, db: ctx.db, config: ctx.config });
  const deps = { models: ctx.models, db: ctx.db };
  ctx.services.catalog = createCatalogService(deps);
  ctx.services.categories = createCategoriesService(deps);
  ctx.services.cart = createCartService(deps);
  ctx.services.stock = createStockService(deps);
  ctx.services.integration = createIntegrationService({
    ...deps,
    config: ctx.config,
    supplierClient: ctx.supplierClient,
    getOrders: () => ctx.services.orders, // late-bound: orders needs integration to enqueue
    logger: ctx.logger,
  });
  ctx.services.orders = createOrdersService({
    ...deps,
    stock: ctx.services.stock,
    integration: ctx.services.integration,
    cart: ctx.services.cart,
  });
  ctx.services.orderQueries = createOrdersQueries({
    models: ctx.models,
    orders: ctx.services.orders,
  });
  return ctx;
}
