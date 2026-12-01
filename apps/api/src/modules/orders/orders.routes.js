import { Router } from 'express';
import { AppError } from '../../lib/errors.js';
import { requireRole } from '../../middleware/auth.js';
import { toOrderDto } from './orders.serializer.js';

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

export function createOrdersRouter(ctx) {
  const { orders } = ctx.services;
  const router = Router();
  router.use(requireRole('CUSTOMER'));

  router.post('/', async (req, res) => {
    const key = req.get('idempotency-key');
    if (!key) {
      throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    }
    if (!KEY_PATTERN.test(key)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid Idempotency-Key', [
        { path: 'headers.idempotency-key', message: 'must match [A-Za-z0-9_-]{8,100}' },
      ]);
    }
    const { order, created } = await orders.checkout(req.user.id, key);
    res.status(created ? 201 : 200).json(toOrderDto(order, { actorType: 'CUSTOMER' }));
  });

  return router;
}
