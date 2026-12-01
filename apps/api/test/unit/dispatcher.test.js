import { describe, it, expect, vi } from 'vitest';
import { startDispatcher } from '../../src/modules/integration/dispatcher.js';

const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe('dispatcher', () => {
  it('a tick recovers stale operations, then processes the due ones', async () => {
    const calls = [];
    const svc = {
      recoverStale: async () => calls.push('recover'),
      processDueOperations: async () => calls.push('process'),
    };
    const d = startDispatcher({ integrationService: svc, intervalMs: 100_000, logger: logger() });
    await d.tick();
    await d.stop();
    expect(calls).toEqual(['recover', 'process']);
  });

  it('ticks never overlap', async () => {
    let active = 0;
    let maxActive = 0;
    let runs = 0;
    const svc = {
      recoverStale: async () => {},
      processDueOperations: async () => {
        runs++;
        active++;
        maxActive = Math.max(maxActive, active);
        await sleep(60);
        active--;
      },
    };
    const d = startDispatcher({ integrationService: svc, intervalMs: 10, logger: logger() });
    await sleep(200);
    await d.stop();
    expect(maxActive).toBe(1);
    expect(runs).toBeGreaterThanOrEqual(2);
  });

  it('errors are logged and do not stop the loop', async () => {
    const log = logger();
    let n = 0;
    const svc = {
      recoverStale: async () => {},
      processDueOperations: async () => {
        n++;
        if (n === 1) throw new Error('db hiccup');
      },
    };
    const d = startDispatcher({ integrationService: svc, intervalMs: 10, logger: log });
    await sleep(120);
    await d.stop();
    expect(log.error).toHaveBeenCalledWith('dispatcher tick failed', { error: 'db hiccup' });
    expect(n).toBeGreaterThanOrEqual(2);
  });

  it('stop() waits for the tick in flight and stops scheduling', async () => {
    let finished = false;
    const svc = {
      recoverStale: async () => {},
      processDueOperations: async () => {
        await sleep(80);
        finished = true;
      },
    };
    const d = startDispatcher({ integrationService: svc, intervalMs: 5, logger: logger() });
    await sleep(20); // a tick is running now
    await d.stop();
    expect(finished).toBe(true);
    const calls = vi.fn();
    svc.processDueOperations = calls;
    await sleep(40);
    expect(calls).not.toHaveBeenCalled();
  });
});
