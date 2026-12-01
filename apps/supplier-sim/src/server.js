import { createSimulator } from './app.js';

const port = Number.parseInt(process.env.SIM_PORT ?? '4001', 10);
const sim = createSimulator({
  webhookSecret: process.env.SUPPLIER_WEBHOOK_SECRET || 'dev-webhook-secret',
  callbackDelayMs: Number.parseInt(process.env.SIM_CALLBACK_DELAY_MS ?? '300', 10),
  logger: console,
});

const server = sim.app.listen(port, () => console.log(`supplier simulator listening on :${port}`));
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
