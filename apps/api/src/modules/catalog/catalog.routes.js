import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { requireRole } from '../../middleware/auth.js';
import { toProductDto } from './catalog.serializer.js';
import {
  categoryBody,
  createProductBody,
  idParams,
  listProductsQuery,
  sellerListQuery,
  updateProductBody,
} from './catalog.schemas.js';

const page = (result) => ({ ...result, items: result.items.map(toProductDto) });

export function createCategoriesRouter(ctx) {
  const { categories } = ctx.services;
  const router = Router();
  router.get('/', async (_req, res) => {
    res.json({ items: await categories.list({ activeOnly: true }) });
  });
  return router;
}

export function createProductsRouter(ctx) {
  const { catalog } = ctx.services;
  const router = Router();

  router.get('/', validate({ query: listProductsQuery }), async (req, res) => {
    res.json(page(await catalog.listPublic(req.valid.query)));
  });

  router.get('/:id', validate({ params: idParams }), async (req, res) => {
    res.json(toProductDto(await catalog.getPublic(req.valid.params.id)));
  });

  return router;
}

export function createSellerProductsRouter(ctx) {
  const { catalog } = ctx.services;
  const router = Router();
  router.use(requireRole('SELLER'));

  router.get('/', validate({ query: sellerListQuery }), async (req, res) => {
    res.json(page(await catalog.listForSeller(req.user.id, req.valid.query)));
  });

  router.get('/:id', validate({ params: idParams }), async (req, res) => {
    res.json(toProductDto(await catalog.getForSeller(req.user.id, req.valid.params.id)));
  });

  router.post('/', validate({ body: createProductBody }), async (req, res) => {
    const product = await catalog.create(req.user.id, req.valid.body);
    res.status(201).json(toProductDto(product));
  });

  router.patch(
    '/:id',
    validate({ params: idParams, body: updateProductBody }),
    async (req, res) => {
      const product = await catalog.update(req.user.id, req.valid.params.id, req.valid.body);
      res.json(toProductDto(product));
    },
  );

  router.delete('/:id', validate({ params: idParams }), async (req, res) => {
    await catalog.archive(req.user.id, req.valid.params.id);
    res.status(204).end();
  });

  return router;
}

export function createAdminCategoriesRouter(ctx) {
  const { categories } = ctx.services;
  const router = Router();
  router.use(requireRole('ADMIN'));

  router.get('/', async (_req, res) => {
    res.json({ items: await categories.list({ activeOnly: false }) });
  });
  router.post('/', validate({ body: categoryBody }), async (req, res) => {
    res.status(201).json(await categories.create(req.valid.body));
  });
  router.patch('/:id', validate({ params: idParams, body: categoryBody }), async (req, res) => {
    res.json(await categories.rename(req.valid.params.id, req.valid.body));
  });
  router.delete('/:id', validate({ params: idParams }), async (req, res) => {
    await categories.remove(req.valid.params.id);
    res.status(204).end();
  });

  return router;
}
