import { z } from 'zod';
import { pageQuery } from '../../lib/pagination.js';
import { ALL_STATUSES } from './stateMachine.js';

export const idParams = z.object({ id: z.coerce.number().int().positive() });

const status = z.enum(ALL_STATUSES);

export const customerListQuery = z.object({
  status: status.optional(),
  sort: z.enum(['newest', 'oldest']).default('newest'),
  ...pageQuery,
});

export const sellerListQuery = z.object({ status: status.optional(), ...pageQuery });

// "2026-03-01" or a full ISO timestamp. A bare date means start of day for `from`, end of day for `to`.
const bound = (endOfDay) =>
  z
    .string()
    .trim()
    .refine((v) => !Number.isNaN(Date.parse(v)), 'must be an ISO date')
    .transform((v) =>
      /^\d{4}-\d{2}-\d{2}$/.test(v)
        ? new Date(`${v}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`)
        : new Date(v),
    );

export const adminListQuery = z
  .object({
    status: status.optional(),
    customerId: z.coerce.number().int().positive().optional(),
    from: bound(false).optional(),
    to: bound(true).optional(),
    sort: z.enum(['newest', 'oldest']).default('newest'),
    ...pageQuery,
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    path: ['from'],
    message: 'must not be after "to"',
  });

export const cancelBody = z
  .object({ reason: z.string().trim().min(1).max(500).optional() })
  .strict();

export const transitionBody = z
  .object({ to: status, reason: z.string().trim().min(3).max(500) })
  .strict();
