import { describe, it, expect } from 'vitest';
import { parseDurationMs } from '../../src/lib/duration.js';

describe('parseDurationMs', () => {
  it('parses units and bare seconds', () => {
    expect(parseDurationMs('2h')).toBe(7_200_000);
    expect(parseDurationMs('30m')).toBe(1_800_000);
    expect(parseDurationMs('45s')).toBe(45_000);
    expect(parseDurationMs('1d')).toBe(86_400_000);
    expect(parseDurationMs('60')).toBe(60_000);
  });
  it('rejects garbage', () => {
    expect(() => parseDurationMs('soon')).toThrow(/Invalid duration/);
  });
});
