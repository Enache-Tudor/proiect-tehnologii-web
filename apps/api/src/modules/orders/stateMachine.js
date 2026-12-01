// Single source of truth for the order state graph (STA).
// Everything else (service, DB trigger, DTO.allowedTransitions) derives from this file.
import { AppError } from '../../lib/errors.js';

export const STATUS = Object.freeze({
  CREATED: 'CREATED',
  AWAITING_SUPPLIER: 'AWAITING_SUPPLIER',
  CONFIRMED: 'CONFIRMED',
  SHIPPED: 'SHIPPED',
  DELIVERED: 'DELIVERED',
  CANCELLED: 'CANCELLED',
  FAILED: 'FAILED',
});

export const ACTOR = Object.freeze({
  CUSTOMER: 'CUSTOMER',
  SELLER: 'SELLER',
  ADMIN: 'ADMIN',
  SYSTEM: 'SYSTEM',
  SUPPLIER: 'SUPPLIER',
});

export const ALL_STATUSES = Object.freeze(Object.values(STATUS));
export const ALL_ACTORS = Object.freeze(Object.values(ACTOR));

const { CREATED, AWAITING_SUPPLIER, CONFIRMED, SHIPPED, DELIVERED, CANCELLED, FAILED } = STATUS;
const { CUSTOMER, ADMIN, SYSTEM, SUPPLIER } = ACTOR;

// Declarative table: { from, to, actors }. SELLER intentionally has no transition (see ADR-001).
export const TRANSITIONS = Object.freeze(
  [
    { from: CREATED, to: AWAITING_SUPPLIER, actors: [SYSTEM] },
    { from: CREATED, to: FAILED, actors: [SYSTEM] },
    { from: CREATED, to: CANCELLED, actors: [CUSTOMER, ADMIN] },
    { from: AWAITING_SUPPLIER, to: CONFIRMED, actors: [SUPPLIER] },
    { from: AWAITING_SUPPLIER, to: FAILED, actors: [SUPPLIER] },
    { from: AWAITING_SUPPLIER, to: CANCELLED, actors: [CUSTOMER, ADMIN] },
    { from: CONFIRMED, to: SHIPPED, actors: [SUPPLIER, ADMIN] },
    { from: CONFIRMED, to: CANCELLED, actors: [ADMIN] },
    { from: SHIPPED, to: DELIVERED, actors: [SUPPLIER, ADMIN] },
  ].map((t) => Object.freeze({ ...t, actors: Object.freeze(t.actors) })),
);

export const TERMINAL_STATUSES = Object.freeze(
  ALL_STATUSES.filter((s) => !TRANSITIONS.some((t) => t.from === s)),
);

// Statuses that give the reserved stock back.
export const STOCK_RELEASING_STATUSES = Object.freeze([CANCELLED, FAILED]);

export function checkTransition(from, to, actorType) {
  if (!ALL_STATUSES.includes(from) || !ALL_STATUSES.includes(to)) {
    return { ok: false, code: 'UNKNOWN_STATUS' };
  }
  if (!ALL_ACTORS.includes(actorType)) return { ok: false, code: 'UNKNOWN_ACTOR' };
  const edge = TRANSITIONS.find((t) => t.from === from && t.to === to);
  if (!edge) return { ok: false, code: 'INVALID_TRANSITION' };
  if (!edge.actors.includes(actorType)) return { ok: false, code: 'FORBIDDEN_TRANSITION' };
  return { ok: true };
}

export function assertTransition(from, to, actorType) {
  const result = checkTransition(from, to, actorType);
  if (result.ok) return;
  switch (result.code) {
    case 'UNKNOWN_STATUS':
      throw new AppError(400, 'VALIDATION_ERROR', `Unknown status: ${from} -> ${to}`, [
        { path: 'to', message: 'unknown status' },
      ]);
    case 'UNKNOWN_ACTOR':
      throw new AppError(400, 'VALIDATION_ERROR', `Unknown actor: ${actorType}`);
    case 'FORBIDDEN_TRANSITION':
      throw new AppError(
        403,
        'FORBIDDEN_TRANSITION',
        `${actorType} may not move an order from ${from} to ${to}`,
      );
    default:
      throw new AppError(409, 'INVALID_TRANSITION', `Cannot move an order from ${from} to ${to}`);
  }
}

// Target statuses the given actor may move an order to, from `from`.
export function allowedTransitions(from, actorType) {
  return TRANSITIONS.filter((t) => t.from === from && t.actors.includes(actorType)).map(
    (t) => t.to,
  );
}

// True if some edge leads into `to` and the actor is allowed on it (used for repeated requests).
export function canActorEverReach(to, actorType) {
  return TRANSITIONS.some((t) => t.to === to && t.actors.includes(actorType));
}

export function allTransitionPairs() {
  return TRANSITIONS.map((t) => `${t.from}>${t.to}`);
}
