// Composition root: wires config, DB, outbound clients and services together.
// Services are added here phase by phase.
import { createAuthService } from './modules/auth/auth.service.js';

function buildBase({ config, db, supplierClient = null, logger }) {
  return {
    config,
    db,
    models: db.models,
    logger,
    supplierClient,
    dispatcher: null, // set by server.js when the dispatcher is started (phase 5)
    services: {},
  };
}

export function createContext(args) {
  const ctx = buildBase(args);
  ctx.services.auth = createAuthService({ models: ctx.models, db: ctx.db, config: ctx.config });
  return ctx;
}
