import { loadConfig } from './config.js';
import { createDatabase } from './db/database.js';
import { syncSchema } from './db/schema.js';
import { createContext } from './context.js';
import { createApp } from './app.js';
import { createLogger } from './lib/logger.js';
import { createShutdown } from './lib/shutdown.js';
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
  logger.info('api listening', { port: server.address().port, env: config.nodeEnv });
});

const shutdown = createShutdown({ server, ctx, db, logger });
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
