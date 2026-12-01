import { ALL_STATUSES, allTransitionPairs } from '../modules/orders/stateMachine.js';

const list = (values) => values.map((v) => `'${v}'`).join(', ');

const ROLES = ['CUSTOMER', 'SELLER', 'ADMIN'];
const PRODUCT_STATUSES = ['ACTIVE', 'ARCHIVED'];

// name, event, table, optional WHEN clause, violation condition, message
function check(name, event, table, condition, message, { of, when } = {}) {
  return {
    name,
    sql: `CREATE TRIGGER ${name} BEFORE ${event}${of ? ` OF ${of}` : ''} ON ${table}
${when ? `WHEN ${when}\n` : ''}BEGIN
  SELECT RAISE(ABORT, '${message}') WHERE ${condition};
END`,
  };
}

// SQLite via Sequelize has no CHECK constraints, so invariants are enforced by triggers.
export function buildTriggers() {
  const productBad = `NEW.stock < 0 OR NEW.price_cents < 0 OR NEW.status NOT IN (${list(PRODUCT_STATUSES)})`;
  const roleBad = `NEW.role NOT IN (${list(ROLES)})`;
  const pairs = list(allTransitionPairs());
  const noMutation = (table) => [
    check(`trg_${table}_no_update`, 'UPDATE', table, '1', 'CHECK_FAILED:append_only'),
    check(`trg_${table}_no_delete`, 'DELETE', table, '1', 'CHECK_FAILED:append_only'),
  ];

  return [
    check('trg_products_check_ins', 'INSERT', 'products', productBad, 'CHECK_FAILED:products'),
    check('trg_products_check_upd', 'UPDATE', 'products', productBad, 'CHECK_FAILED:products'),
    check('trg_cart_items_qty_ins', 'INSERT', 'cart_items', 'NEW.qty <= 0', 'CHECK_FAILED:qty'),
    check('trg_cart_items_qty_upd', 'UPDATE', 'cart_items', 'NEW.qty <= 0', 'CHECK_FAILED:qty'),
    check(
      'trg_order_items_check_ins',
      'INSERT',
      'order_items',
      'NEW.qty <= 0 OR NEW.unit_price_cents < 0',
      'CHECK_FAILED:qty',
    ),
    check(
      'trg_order_items_check_upd',
      'UPDATE',
      'order_items',
      'NEW.qty <= 0 OR NEW.unit_price_cents < 0',
      'CHECK_FAILED:qty',
    ),
    check('trg_users_role_ins', 'INSERT', 'users', roleBad, 'CHECK_FAILED:role'),
    check('trg_users_role_upd', 'UPDATE', 'users', roleBad, 'CHECK_FAILED:role'),
    // Orders: INSERT only validates that the status exists (the seed inserts final states directly).
    check(
      'trg_orders_check_ins',
      'INSERT',
      'orders',
      `NEW.status NOT IN (${list(ALL_STATUSES)}) OR NEW.total_cents < 0`,
      'CHECK_FAILED:status',
    ),
    check('trg_orders_total_upd', 'UPDATE', 'orders', 'NEW.total_cents < 0', 'CHECK_FAILED:total'),
    // Generated from stateMachine.js: the only legal status changes are the declared edges.
    check(
      'trg_orders_status_transition',
      'UPDATE',
      'orders',
      `(OLD.status || '>' || NEW.status) NOT IN (${pairs})`,
      'INVALID_TRANSITION',
      { of: 'status', when: 'NEW.status <> OLD.status' },
    ),
    ...noMutation('order_status_history'),
    ...noMutation('inbound_events'),
  ];
}

// Idempotent: triggers are dropped and recreated on every start.
export async function applyConstraints(sequelize) {
  for (const { name, sql } of buildTriggers()) {
    await sequelize.query(`DROP TRIGGER IF EXISTS ${name}`);
    await sequelize.query(sql);
  }
}
