import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import bcrypt from 'bcryptjs';
import { runSeed, SEED_PASSWORDS } from '../../src/db/seed.js';
import { createDatabase } from '../../src/db/database.js';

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
});
