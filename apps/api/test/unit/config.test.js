import { describe, it, expect } from 'vitest';
import { loadConfig } from '../../src/config.js';

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig({}, {});
    expect(c.port).toBe(3000);
    expect(c.supplier.maxAttempts).toBe(4);
    expect(c.dispatcher.enabled).toBe(true);
  });

  it('reads env values and deep-merges overrides on nested sections', () => {
    const c = loadConfig(
      { supplier: { timeoutMs: 300 }, dispatcher: { enabled: false } },
      { SUPPLIER_MAX_ATTEMPTS: '7', PORT: '8080' },
    );
    expect(c.supplier.timeoutMs).toBe(300);
    expect(c.supplier.maxAttempts).toBe(7); // untouched sibling key kept
    expect(c.dispatcher.enabled).toBe(false);
    expect(c.publicBaseUrl).toBe('http://localhost:8080');
  });

  it('requires JWT_SECRET in production', () => {
    expect(() => loadConfig({}, { NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(loadConfig({}, { NODE_ENV: 'production', JWT_SECRET: 'x' }).isProd).toBe(true);
  });
});
