import { describe, it, expect } from 'vitest';
import {
  ALL_ACTORS,
  ALL_STATUSES,
  TERMINAL_STATUSES,
  TRANSITIONS,
  STOCK_RELEASING_STATUSES,
  allTransitionPairs,
  allowedTransitions,
  assertTransition,
  canActorEverReach,
  checkTransition,
} from '../../src/modules/orders/stateMachine.js';

// Independent copy of the spec table (§8.1) so the test does not just mirror the implementation.
const SPEC = {
  'CREATED>AWAITING_SUPPLIER': ['SYSTEM'],
  'CREATED>FAILED': ['SYSTEM'],
  'CREATED>CANCELLED': ['CUSTOMER', 'ADMIN'],
  'AWAITING_SUPPLIER>CONFIRMED': ['SUPPLIER'],
  'AWAITING_SUPPLIER>FAILED': ['SUPPLIER'],
  'AWAITING_SUPPLIER>CANCELLED': ['CUSTOMER', 'ADMIN'],
  'CONFIRMED>SHIPPED': ['SUPPLIER', 'ADMIN'],
  'CONFIRMED>CANCELLED': ['ADMIN'],
  'SHIPPED>DELIVERED': ['SUPPLIER', 'ADMIN'],
};

describe('stateMachine', () => {
  it('U-SM-01: checkTransition is ok exactly for the (from,to,actor) triples in the table', () => {
    for (const from of ALL_STATUSES) {
      for (const to of ALL_STATUSES) {
        for (const actor of ALL_ACTORS) {
          const expected = SPEC[`${from}>${to}`]?.includes(actor) ?? false;
          expect(checkTransition(from, to, actor).ok, `${from}>${to} by ${actor}`).toBe(expected);
        }
      }
    }
  });

  it('distinguishes missing edge (INVALID_TRANSITION) from wrong actor (FORBIDDEN_TRANSITION)', () => {
    expect(checkTransition('DELIVERED', 'CREATED', 'ADMIN').code).toBe('INVALID_TRANSITION');
    expect(checkTransition('CREATED', 'AWAITING_SUPPLIER', 'ADMIN').code).toBe(
      'FORBIDDEN_TRANSITION',
    );
    expect(checkTransition('NOPE', 'CREATED', 'ADMIN').code).toBe('UNKNOWN_STATUS');
    expect(checkTransition('CREATED', 'NOPE', 'ADMIN').code).toBe('UNKNOWN_STATUS');
    expect(checkTransition('CREATED', 'CANCELLED', 'ROBOT').code).toBe('UNKNOWN_ACTOR');
  });

  it('U-SM-02: terminal states have no transitions; allowedTransitions per role', () => {
    expect([...TERMINAL_STATUSES].sort()).toEqual(['CANCELLED', 'DELIVERED', 'FAILED']);
    for (const s of TERMINAL_STATUSES) {
      for (const a of ALL_ACTORS) expect(allowedTransitions(s, a)).toEqual([]);
    }
    expect(allowedTransitions('CREATED', 'CUSTOMER')).toEqual(['CANCELLED']);
    expect(allowedTransitions('CREATED', 'SYSTEM')).toEqual(['AWAITING_SUPPLIER', 'FAILED']);
    expect(allowedTransitions('CONFIRMED', 'ADMIN')).toEqual(['SHIPPED', 'CANCELLED']);
    expect(allowedTransitions('CONFIRMED', 'CUSTOMER')).toEqual([]);
    expect(allowedTransitions('SHIPPED', 'SUPPLIER')).toEqual(['DELIVERED']);
    for (const s of ALL_STATUSES) expect(allowedTransitions(s, 'SELLER')).toEqual([]);
  });

  it('U-SM-03: assertTransition throws 409 / 403 / 400 as appropriate', () => {
    expect(() => assertTransition('CREATED', 'CANCELLED', 'CUSTOMER')).not.toThrow();
    expect(() => assertTransition('DELIVERED', 'CANCELLED', 'ADMIN')).toThrow(
      expect.objectContaining({ status: 409, code: 'INVALID_TRANSITION' }),
    );
    expect(() => assertTransition('CREATED', 'AWAITING_SUPPLIER', 'ADMIN')).toThrow(
      expect.objectContaining({ status: 403, code: 'FORBIDDEN_TRANSITION' }),
    );
    expect(() => assertTransition('CREATED', 'NOPE', 'ADMIN')).toThrow(
      expect.objectContaining({ status: 400, code: 'VALIDATION_ERROR' }),
    );
    expect(() => assertTransition('CREATED', 'CANCELLED', 'ROBOT')).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });

  it('U-SM-04: allTransitionPairs has exactly one entry per edge', () => {
    const pairs = allTransitionPairs();
    expect(pairs).toHaveLength(TRANSITIONS.length);
    expect(pairs).toHaveLength(Object.keys(SPEC).length);
    expect(new Set(pairs).size).toBe(pairs.length);
    expect([...pairs].sort()).toEqual(Object.keys(SPEC).sort());
  });

  it('canActorEverReach / STOCK_RELEASING_STATUSES', () => {
    expect(canActorEverReach('CANCELLED', 'CUSTOMER')).toBe(true);
    expect(canActorEverReach('CANCELLED', 'SUPPLIER')).toBe(false);
    expect(canActorEverReach('CONFIRMED', 'ADMIN')).toBe(false);
    expect(canActorEverReach('CONFIRMED', 'SUPPLIER')).toBe(true);
    expect([...STOCK_RELEASING_STATUSES].sort()).toEqual(['CANCELLED', 'FAILED']);
  });
});
