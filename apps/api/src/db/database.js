import fs from 'node:fs';
import path from 'node:path';
import { Sequelize, Transaction } from 'sequelize';
import { defineModels } from './models.js';

export async function createDatabase({ storage, logging = false } = {}) {
  if (!storage) throw new Error('createDatabase: storage is required');
  if (storage !== ':memory:')
    fs.mkdirSync(path.dirname(path.resolve(storage)), { recursive: true });

  const sequelize = new Sequelize({
    dialect: 'sqlite',
    storage,
    logging,
    transactionType: Transaction.TYPES.IMMEDIATE,
    // Safety net for several processes (e.g. seed while the API runs).
    retry: { max: 10, match: [/SQLITE_BUSY/] },
  });
  // Sequelize enables foreign_keys on every sqlite connection; WAL is persisted in the file.
  await sequelize.query('PRAGMA journal_mode=WAL');
  await sequelize.query('PRAGMA foreign_keys=ON');

  const models = defineModels(sequelize);

  // SQLite has a single writer: serialize top-level write transactions in-process.
  // A transaction passed in (`outer`) is reused, so services compose without deadlocking.
  let tail = Promise.resolve();
  function withTransaction(fn, outer) {
    if (outer) return Promise.resolve().then(() => fn(outer));
    const run = tail.then(() => sequelize.transaction((t) => fn(t)));
    tail = run.catch(() => {});
    return run;
  }

  return {
    sequelize,
    models,
    withTransaction,
    async ping() {
      await sequelize.query('SELECT 1');
      return true;
    },
    close: () => sequelize.close(),
  };
}
