import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { requireRole } from '../../middleware/auth.js';

const productParams = z.object({ productId: z.coerce.number().int().positive() });
const setBody = z.object({ qty: z.number().int().min(1).max(100) }).strict();

export function createCartRouter(ctx) {
  const { cart } = ctx.services;
  const router = Router();
  router.use(requireRole('CUSTOMER'));

  router.get('/', async (req, res) => {
    res.json(await cart.getCart(req.user.id));
  });

  router.put(
    '/items/:productId',
    validate({ params: productParams, body: setBody }),
    async (req, res) => {
      res.json(await cart.setItem(req.user.id, req.valid.params.productId, req.valid.body.qty));
    },
  );

  router.delete('/items/:productId', validate({ params: productParams }), async (req, res) => {
    res.json(await cart.removeItem(req.user.id, req.valid.params.productId));
  });

  router.delete('/', async (req, res) => {
    await cart.clear(req.user.id);
    res.status(204).end();
  });

  return router;
}
