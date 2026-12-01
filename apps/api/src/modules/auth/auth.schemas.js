import { z } from 'zod';

const email = z.string().trim().toLowerCase().email().max(254);

const password = z
  .string()
  .min(8, 'must be at least 8 characters')
  .refine((p) => Buffer.byteLength(p, 'utf8') <= 72, 'must be at most 72 bytes')
  .refine((p) => /[A-Za-z]/.test(p), 'must contain a letter')
  .refine((p) => /\d/.test(p), 'must contain a digit');

// role is restricted to self-registrable roles: ADMIN can only come from the seed.
export const registerBody = z
  .object({
    email,
    password,
    name: z.string().trim().min(1).max(100),
    role: z.enum(['CUSTOMER', 'SELLER']),
    shopName: z.string().trim().min(1).max(100).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.role === 'SELLER' && !value.shopName) {
      ctx.addIssue({ code: 'custom', path: ['shopName'], message: 'required for sellers' });
    }
  });

// Login does not re-validate password strength (would leak the policy and reject old accounts).
export const loginBody = z.object({ email, password: z.string().min(1).max(200) }).strict();
