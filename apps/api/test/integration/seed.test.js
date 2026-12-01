import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import bcrypt from 'bcryptjs';
import { runSeed, SEED_PASSWORDS } from '../../src/db/seed.js';
import { createDatabase } from '../../src/db/database.js';
import { checkTransition, TERMINAL_STATUSES } from '../../src/modules/orders/stateMachine.js';

describe('seed', () => {
  it('is deterministic and produces the documented dataset', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-seed-'));
    const now = new Date('2026-12-01T00:00:00Z');
    const snapshot = async (file) => {
      await runSeed({ storage: file, seed: 7, now });
      const db = await createDatabase({ storage: file });
      try {
        const { User, Category, Product } = db.models;
        const products = await Product.findAll({ order: [['id', 'ASC']], raw: true });
        return {
          counts: [await User.count(), await Category.count(), products.length],
          roles: {
            ADMIN: await User.count({ where: { role: 'ADMIN' } }),
            SELLER: await User.count({ where: { role: 'SELLER' } }),
            CUSTOMER: await User.count({ where: { role: 'CUSTOMER' } }),
          },
          products,
          admin: await User.findOne({ where: { email: 'admin@example.com' } }),
          cat: await Category.count(),
        };
      } finally {
        await db.close();
      }
    };
    try {
      const a = await snapshot(path.join(dir, 'a.sqlite'));
      const b = await snapshot(path.join(dir, 'b.sqlite'));

      expect(a.counts).toEqual([36, 20, 600]);
      expect(a.roles).toEqual({ ADMIN: 1, SELLER: 5, CUSTOMER: 30 });
      expect(a.products.map((p) => [p.title, p.priceCents, p.stock])).toEqual(
        b.products.map((p) => [p.title, p.priceCents, p.stock]),
      );

      const zero = a.products.filter((p) => p.stock === 0).length;
      const archived = a.products.filter((p) => p.status === 'ARCHIVED').length;
      expect(zero).toBeGreaterThan(10);
      expect(zero).toBeLessThan(60);
      expect(archived).toBeGreaterThan(10);
      expect(archived).toBeLessThan(60);
      for (const p of a.products) {
        expect(p.priceCents).toBeGreaterThanOrEqual(199);
        expect(p.priceCents).toBeLessThanOrEqual(499_999);
        expect(p.stock).toBeGreaterThanOrEqual(0);
        expect(p.stock).toBeLessThanOrEqual(200);
      }
      // created_at spread over the last 180 days
      const ages = a.products.map((p) => (now - new Date(p.createdAt)) / 86_400_000);
      expect(Math.min(...ages)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...ages)).toBeLessThanOrEqual(180.01);
      expect(Math.max(...ages) - Math.min(...ages)).toBeGreaterThan(100);

      expect(await bcrypt.compare(SEED_PASSWORDS.ADMIN, a.admin.passwordHash)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('seeds 120 coherent orders: valid history paths, matching totals, consistent outbox', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-seed-orders-'));
    const storage = path.join(dir, 'o.sqlite');
    try {
      const result = await runSeed({ storage, seed: 42 });
      expect(result.orders).toBe(120);
      const db = await createDatabase({ storage });
      try {
        const { Order, OrderItem, OrderStatusHistory, ExternalOperation, Product } = db.models;
        const orders = await Order.findAll({ order: [['id', 'ASC']] });
        const byStatus = {};
        for (const o of orders) byStatus[o.status] = (byStatus[o.status] ?? 0) + 1;
        expect(byStatus).toEqual({
          CREATED: 10,
          AWAITING_SUPPLIER: 10,
          CONFIRMED: 15,
          SHIPPED: 15,
          DELIVERED: 45,
          CANCELLED: 15,
          FAILED: 10,
        });

        for (const o of orders) {
          const history = await OrderStatusHistory.findAll({
            where: { orderId: o.id },
            order: [['id', 'ASC']],
          });
          expect(history[0]).toMatchObject({
            fromStatus: null,
            toStatus: 'CREATED',
            actorType: 'CUSTOMER',
          });
          for (let i = 1; i < history.length; i++) {
            expect(history[i].fromStatus).toBe(history[i - 1].toStatus);
            expect(
              checkTransition(history[i].fromStatus, history[i].toStatus, history[i].actorType).ok,
            ).toBe(true);
            expect(history[i].createdAt >= history[i - 1].createdAt).toBe(true);
          }
          expect(history.at(-1).toStatus).toBe(o.status);
          expect(o.version).toBe(history.length - 1);

          const items = await OrderItem.findAll({ where: { orderId: o.id } });
          expect(items.length).toBeGreaterThanOrEqual(1);
          expect(items.length).toBeLessThanOrEqual(4);
          expect(items.reduce((s, i) => s + i.unitPriceCents * i.qty, 0)).toBe(o.totalCents);

          const ops = await ExternalOperation.findAll({ where: { orderId: o.id } });
          expect(ops).toHaveLength(1);
          const accepted = history.some((h) => h.toStatus === 'AWAITING_SUPPLIER');
          expect(Boolean(o.supplierOrderId)).toBe(accepted);
          if (accepted)
            expect(ops[0]).toMatchObject({ status: 'SUCCEEDED', externalRef: o.supplierOrderId });
          else if (o.status === 'FAILED')
            expect(ops[0]).toMatchObject({ status: 'FAILED', attempts: 4 });
          else if (o.status === 'CANCELLED') expect(ops[0].status).toBe('SKIPPED');
          else expect(ops[0]).toMatchObject({ status: 'PENDING', nextRetryAt: null });
          if (TERMINAL_STATUSES.includes(o.status))
            expect(history.at(-1).createdAt <= o.updatedAt).toBe(true);
        }
        // seeding orders must not touch product stock
        expect(await Product.count({ where: { stock: { lt: 0 } } })).toBe(0);
      } finally {
        await db.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
