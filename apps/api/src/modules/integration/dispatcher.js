// Background loop: recover stuck operations, then process the due ones.
// Ticks never overlap and errors never stop the loop.
export function startDispatcher({ integrationService, intervalMs, logger }) {
  let running = null;

  function tick() {
    if (running) return running; // previous tick still going: do not stack
    running = (async () => {
      try {
        await integrationService.recoverStale();
        await integrationService.processDueOperations();
      } catch (err) {
        logger.error('dispatcher tick failed', { error: err.message });
      } finally {
        running = null;
      }
    })();
    return running;
  }

  const timer = setInterval(tick, intervalMs);

  return {
    tick,
    // Stops scheduling and waits for the tick in flight (graceful shutdown).
    async stop() {
      clearInterval(timer);
      if (running) await running;
    },
  };
}
