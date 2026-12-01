import { z } from 'zod';
import { pageQuery } from '../../lib/pagination.js';

export const idParams = z.object({ id: z.coerce.number().int().positive() });

const cents = z.coerce.number().int().min(0).max(100_000_000);
const boolString = z.enum(['true', 'false']).transform((v) => v === 'true');

export const listProductsQuery = z
  .object({
    q: z.string().trim().max(100).optional(),
    categoryId: z.coerce.number().int().positive().optional(),
    sellerId: z.coerce.number().int().positive().optional(),
    minPrice: cents.optional(),
    maxPrice: cents.optional(),
    inStock: boolString.optional(),
    sort: z.enum(['newest', 'price_asc', 'price_desc', 'title_asc']).default('newest'),
    ...pageQuery,
  })
  .refine((v) => v.minPrice === undefined || v.maxPrice === undefined || v.minPrice <= v.maxPrice, {
    path: ['minPrice'],
    message: 'must be less than or equal to maxPrice',
  });

export const sellerListQuery = z.object({
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  ...pageQuery,
});

const productFields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().max(5000).nullable().optional(),
  priceCents: z.number().int().min(0).max(100_000_000),
  stock: z.number().int().min(0).max(1_000_000),
  categoryId: z.number().int().positive(),
};

export const createProductBody = z.object(productFields).strict();

export const updateProductBody = z
  .object({
    title: productFields.title.optional(),
    description: productFields.description,
    priceCents: productFields.priceCents.optional(),
    stock: productFields.stock.optional(),
    categoryId: productFields.categoryId.optional(),
    status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' });

export const categoryBody = z.object({ name: z.string().trim().min(1).max(80) }).strict();
