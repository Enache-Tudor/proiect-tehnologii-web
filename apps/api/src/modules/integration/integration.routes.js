import { Router } from 'express';
import { unauthenticated } from '../../lib/errors.js';
import { verifySignature } from '../../lib/hmac.js';
import { validate } from '../../middleware/validate.js';
import { requireRole } from '../../middleware/auth.js';
import { callbackBody, operationParams, operationsQuery } from './integration.schemas.js';
import { toOperationDto } from './integration.serializer.js';

// Machine-to-machine: authenticated by HMAC over the raw body, not by a user session.
export function createSupplierCallbackRouter(ctx) {
  const { integration } = ctx.services;
  const router = Router();

  const requireSignature = (req, _res, next) => {
    const ok = verifySignature(
      req.rawBody,
      req.get('x-signature'),
      ctx.config.supplier.webhookSecret,
    );
    if (!ok) return next(unauthenticated('Invalid signature', 'INVALID_SIGNATURE'));
    next();
  };

  router.post(
    '/callbacks',
    requireSignature,
    validate({ body: callbackBody }),
    async (req, res) => {
      const { duplicate, outcome } = await integration.handleCallback(req.valid.body);
      res.json({ received: true, duplicate, outcome });
    },
  );

  return router;
}

export function createAdminIntegrationRouter(ctx) {
  const { integration } = ctx.services;
  const router = Router();
  router.use(requireRole('ADMIN'));

  router.get('/operations', validate({ query: operationsQuery }), async (req, res) => {
    const result = await integration.listOperations(req.valid.query);
    res.json({ ...result, items: result.items.map(toOperationDto) });
  });

  router.post(
    '/operations/:id/retry-now',
    validate({ params: operationParams }),
    async (req, res) => {
      res.json(toOperationDto(await integration.retryNow(req.valid.params.id)));
    },
  );

  router.get('/stats', async (_req, res) => {
    res.json(await integration.stats());
  });

  return router;
}
