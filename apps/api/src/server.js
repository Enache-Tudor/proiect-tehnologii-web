import { loadConfig } from './config.js';
import { createDatabase } from './db/database.js';
import { syncSchema } from './db/schema.js';
import { createContext } from './context.js';
import { createApp } from './app.js';
import { createLogger } from './lib/logger.js';
import { startDispatcher } from './modules/integration/dispatcher.js';

const config = loadConfig();
const logger = createLogger();

const db = await createDatabase({ storage: config.db.storage });
await syncSchema(db.sequelize);

const ctx = createContext({ config, db, logger });
const app = createApp(ctx);

if (config.dispatcher.enabled) {
  ctx.dispatcher = startDispatcher({
    integrationService: ctx.services.integration,
    intervalMs: config.dispatcher.intervalMs,
    logger,
  });
}

const server = app.listen(config.port, () => {
  logger.info('api listening', { port: config.port, env: config.nodeEnv });
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info('shutting down', { signal });
  server.close(async () => {
    await ctx.dispatcher?.stop(); // let the tick in flight finish before closing the DB
    await db.close();
    process.exit(0);
  });
  server.closeIdleConnections?.();
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
