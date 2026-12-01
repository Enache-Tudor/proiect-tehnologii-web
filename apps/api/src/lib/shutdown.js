// Graceful shutdown: stop accepting requests, let the dispatcher finish its tick, close the DB.
// A second signal is ignored; a hard timer guarantees the process does not hang forever.
export function createShutdown({
  server,
  ctx,
  db,
  logger,
  exit = process.exit,
  timeoutMs = 10_000,
}) {
  let running = null;

  return function shutdown(signal) {
    if (running) return running;
    logger.info('shutting down', { signal });
    const timer = setTimeout(() => {
      logger.error('shutdown timed out, forcing exit');
      exit(1);
    }, timeoutMs);
    timer.unref();

    running = (async () => {
      try {
        await new Promise((resolve) => {
          server.close(() => resolve());
          server.closeIdleConnections?.(); // keep-alive sockets would otherwise delay close()
        });
        await ctx.dispatcher?.stop();
        await db.close();
        clearTimeout(timer);
        exit(0);
      } catch (err) {
        logger.error('shutdown failed', { error: err.message });
        exit(1);
      }
    })();
    return running;
  };
}
