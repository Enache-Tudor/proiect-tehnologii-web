import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../../src/config.js';
import { createDatabase } from '../../src/db/database.js';
import { syncSchema } from '../../src/db/schema.js';
import { createContext } from '../../src/context.js';
import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/lib/logger.js';

// File-backed temp DB (never :memory: — Sequelize shares one connection there and
// concurrent transactions would interleave).
export async function createTestApp({ supplierBaseUrl, configOverrides = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-test-'));
  const config = loadConfig({
    ...configOverrides,
    db: { storage: path.join(dir, 'test.sqlite'), ...configOverrides.db },
    jwt: { secret: 'test-secret', ...configOverrides.jwt },
    supplier: {
      baseUrl: supplierBaseUrl ?? 'http://127.0.0.1:1',
      webhookSecret: 'test',
      timeoutMs: 300,
      baseDelayMs: 10,
      maxDelayMs: 50,
      maxAttempts: 4,
      ...configOverrides.supplier,
    },
    dispatcher: { enabled: false, ...configOverrides.dispatcher },
    // tests log in constantly from one IP; the limiter has its own tests
    loginRateLimit: { windowMs: 60_000, max: 1_000_000, ...configOverrides.loginRateLimit },
  });

  const logger = createLogger({ silent: true });
  const db = await createDatabase({ storage: config.db.storage });
  await syncSchema(db.sequelize, { force: true });
  const ctx = createContext({ config, db, logger });
  const app = createApp(ctx);

  return {
    app,
    ctx,
    db,
    models: db.models,
    async close() {
      await db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
