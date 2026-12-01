import { describe, it, expect, vi } from 'vitest';
import { createShutdown } from '../../src/lib/shutdown.js';

const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

function fixture({ dispatcherStop, dbClose, serverClose } = {}) {
  const order = [];
  const server = {
    close: vi.fn((cb) => {
      order.push('server.close');
      (serverClose ?? ((done) => done()))(cb);
    }),
    closeIdleConnections: vi.fn(),
  };
  const ctx = {
    dispatcher: {
      stop: vi.fn(async () => {
        order.push('dispatcher.stop');
        await dispatcherStop?.();
      }),
    },
  };
  const db = {
    close: vi.fn(async () => {
      order.push('db.close');
      await dbClose?.();
    }),
  };
  const exit = vi.fn();
  return { server, ctx, db, exit, order, log: logger() };
}

describe('createShutdown', () => {
  it('stops the server, then the dispatcher, then the DB, then exits 0', async () => {
    const f = fixture();
    const shutdown = createShutdown({ ...f, logger: f.log });
    await shutdown('SIGTERM');
    expect(f.order).toEqual(['server.close', 'dispatcher.stop', 'db.close']);
    expect(f.server.closeIdleConnections).toHaveBeenCalled();
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(f.log.info).toHaveBeenCalledWith('shutting down', { signal: 'SIGTERM' });
  });

  it('works without a dispatcher (DISPATCHER_ENABLED=false)', async () => {
    const f = fixture();
    f.ctx.dispatcher = null;
    await createShutdown({ ...f, logger: f.log })('SIGINT');
    expect(f.order).toEqual(['server.close', 'db.close']);
    expect(f.exit).toHaveBeenCalledWith(0);
  });

  it('waits for the dispatcher tick in flight before closing the DB', async () => {
    let tickDone = false;
    const f = fixture({
      dispatcherStop: () => new Promise((r) => setTimeout(() => ((tickDone = true), r()), 30)),
      dbClose: () => expect(tickDone).toBe(true),
    });
    await createShutdown({ ...f, logger: f.log })('SIGTERM');
    expect(f.exit).toHaveBeenCalledWith(0);
  });

  it('a second signal does not run the sequence twice', async () => {
    const f = fixture();
    const shutdown = createShutdown({ ...f, logger: f.log });
    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
    expect(f.db.close).toHaveBeenCalledTimes(1);
    expect(f.exit).toHaveBeenCalledTimes(1);
  });

  it('exits 1 if closing fails', async () => {
    const f = fixture({ dbClose: () => Promise.reject(new Error('disk gone')) });
    await createShutdown({ ...f, logger: f.log })('SIGTERM');
    expect(f.exit).toHaveBeenCalledWith(1);
    expect(f.log.error).toHaveBeenCalledWith('shutdown failed', { error: 'disk gone' });
  });

  it('forces exit(1) when shutdown hangs past the timeout', async () => {
    const f = fixture({ serverClose: () => {} }); // close callback never fires
    createShutdown({ ...f, logger: f.log, timeoutMs: 30 })('SIGTERM');
    await new Promise((r) => setTimeout(r, 80));
    expect(f.exit).toHaveBeenCalledWith(1);
    expect(f.log.error).toHaveBeenCalledWith('shutdown timed out, forcing exit');
    expect(f.db.close).not.toHaveBeenCalled();
  });
});
