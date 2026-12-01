import { z } from 'zod';
import { pageQuery } from '../../lib/pagination.js';
import { OPERATION_STATUSES } from './integration.service.js';

export const callbackBody = z.object({
  eventId: z.string().min(1).max(100),
  type: z.enum(['CONFIRMED', 'SHIPPED', 'DELIVERED', 'REJECTED']),
  orderRef: z.string().min(1).max(100),
  supplierOrderId: z.string().min(1).max(100),
  occurredAt: z.string().max(40).optional(),
});

export const operationsQuery = z.object({
  status: z.enum(OPERATION_STATUSES).optional(),
  orderId: z.coerce.number().int().positive().optional(),
  ...pageQuery,
});

export const operationParams = z.object({ id: z.coerce.number().int().positive() });
