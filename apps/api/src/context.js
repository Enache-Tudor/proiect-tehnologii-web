// Composition root: wires config, DB, outbound clients and services together.
// Services are added here phase by phase.
export function createContext({ config, db, supplierClient = null, logger }) {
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
