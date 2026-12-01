import crypto from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { mountSpa } from './lib/static.js';
import { authenticate } from './middleware/auth.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import {
  createAdminIntegrationRouter,
  createSupplierCallbackRouter,
} from './modules/integration/integration.routes.js';
import { createCartRouter } from './modules/cart/cart.routes.js';
import {
  createAdminOrdersRouter,
  createOrdersRouter,
  createSellerOrdersRouter,
} from './modules/orders/orders.routes.js';
import {
  createAdminCategoriesRouter,
  createCategoriesRouter,
  createProductsRouter,
  createSellerProductsRouter,
} from './modules/catalog/catalog.routes.js';
import { apiNotFound, createErrorHandler } from './middleware/errorHandler.js';

// Builds the Express app. Never calls listen() so tests can use supertest directly.
export function createApp(ctx) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet()); // nosniff, frame-ancestors, CSP, HSTS, ...

  app.use((req, res, next) => {
    req.id = crypto.randomUUID();
    res.setHeader('X-Request-Id', req.id);
    next();
  });
  // rawBody is kept for HMAC verification of supplier callbacks (phase 5).
  app.use(
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );

  app.use(cookieParser());

  const api = express.Router();
  api.use(authenticate(ctx.services.auth));
  api.use('/auth', createAuthRouter(ctx));
  api.use('/categories', createCategoriesRouter(ctx));
  api.use('/products', createProductsRouter(ctx));
  api.use('/seller/products', createSellerProductsRouter(ctx));
  api.use('/admin/categories', createAdminCategoriesRouter(ctx));
  api.use('/cart', createCartRouter(ctx));
  api.use('/orders', createOrdersRouter(ctx));
  api.use('/admin/orders', createAdminOrdersRouter(ctx));
  api.use('/seller/orders', createSellerOrdersRouter(ctx));
  api.use('/integrations/supplier', createSupplierCallbackRouter(ctx));
  api.use('/admin/integrations', createAdminIntegrationRouter(ctx));
  api.get('/health', async (_req, res) => {
    let dbStatus = 'ok';
    try {
      await ctx.db.ping();
    } catch {
      dbStatus = 'error';
    }
    res.status(dbStatus === 'ok' ? 200 : 503).json({
      status: dbStatus === 'ok' ? 'ok' : 'degraded',
      db: dbStatus,
      dispatcher: ctx.dispatcher ? 'running' : 'disabled',
    });
  });

  app.use('/api/v1', api);
  app.use('/api', apiNotFound);
  if (ctx.config.staticDir) mountSpa(app, ctx.config.staticDir, ctx.logger);
  app.use(createErrorHandler({ logger: ctx.logger }));
  return app;
}
