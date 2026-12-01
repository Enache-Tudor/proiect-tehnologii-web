import { Router } from 'express';
import { AppError } from '../../lib/errors.js';
import { validate } from '../../middleware/validate.js';
import { requireRole } from '../../middleware/auth.js';
import { toInboundEventDto, toOperationDto } from '../integration/integration.serializer.js';
import { toOrderDto } from './orders.serializer.js';
import {
  adminListQuery,
  cancelBody,
  customerListQuery,
  idParams,
  sellerListQuery,
  transitionBody,
} from './orders.schemas.js';

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

const listDtos = (result, actorType, override = () => ({})) => ({
  ...result,
  items: result.items.map(({ order, items }) =>
    toOrderDto(order, { actorType, list: true, items, ...override(items) }),
  ),
});

export function createOrdersRouter(ctx) {
  const { orders, orderQueries } = ctx.services;
  const router = Router();
  router.use(requireRole('CUSTOMER'));
  const dto = (order) => toOrderDto(order, { actorType: 'CUSTOMER' });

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
    res.status(created ? 201 : 200).json(dto(order));
  });

  router.get('/', validate({ query: customerListQuery }), async (req, res) => {
    res.json(
      listDtos(await orderQueries.listForCustomer(req.user.id, req.valid.query), 'CUSTOMER'),
    );
  });

  router.get('/:id', validate({ params: idParams }), async (req, res) => {
    res.json(dto(await orderQueries.getForCustomer(req.user.id, req.valid.params.id)));
  });

  router.post('/:id/cancel', validate({ params: idParams, body: cancelBody }), async (req, res) => {
    const { order, changed } = await orders.cancelByCustomer(
      req.user.id,
      req.valid.params.id,
      req.valid.body.reason,
    );
    res.json({ order: dto(order), changed });
  });

  return router;
}

export function createAdminOrdersRouter(ctx) {
  const { orders, orderQueries } = ctx.services;
  const router = Router();
  router.use(requireRole('ADMIN'));

  router.get('/', validate({ query: adminListQuery }), async (req, res) => {
    res.json(listDtos(await orderQueries.listForAdmin(req.valid.query), 'ADMIN'));
  });

  router.get('/:id', validate({ params: idParams }), async (req, res) => {
    const { order, operations, inboundEvents } = await orderQueries.getForAdmin(
      req.valid.params.id,
    );
    res.json({
      ...toOrderDto(order, { actorType: 'ADMIN' }),
      operations: operations.map(toOperationDto),
      inboundEvents: inboundEvents.map(toInboundEventDto),
    });
  });

  router.post(
    '/:id/transitions',
    validate({ params: idParams, body: transitionBody }),
    async (req, res) => {
      const { to, reason } = req.valid.body;
      const { order, changed } = await orders.transition(req.valid.params.id, to, {
        actorType: 'ADMIN',
        actorId: req.user.id,
        reason,
      });
      res.json({ order: toOrderDto(order, { actorType: 'ADMIN' }), changed });
    },
  );

  return router;
}

export function createSellerOrdersRouter(ctx) {
  const { orderQueries } = ctx.services;
  const router = Router();
  router.use(requireRole('SELLER'));

  // A seller only sees (and is only totalled on) their own lines of each order.
  router.get('/', validate({ query: sellerListQuery }), async (req, res) => {
    const result = await orderQueries.listForSeller(req.user.id, req.valid.query);
    res.json(
      listDtos(result, 'SELLER', (items) => ({
        totalCents: items.reduce((sum, i) => sum + i.unitPriceCents * i.qty, 0),
      })),
    );
  });

  return router;
}
