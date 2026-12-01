import { z } from 'zod';

// Spread into a query schema: z.object({ ...pageQuery, ... })
export const pageQuery = {
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};

export const offsetOf = ({ page, pageSize }) => (page - 1) * pageSize;

export function paginated(items, { page, pageSize, total }) {
  return { items, page, pageSize, total, totalPages: Math.ceil(total / pageSize) };
}
