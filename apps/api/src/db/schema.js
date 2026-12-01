import { applyConstraints } from './constraints.js';

export async function syncSchema(sequelize, { force = false } = {}) {
  await sequelize.query('PRAGMA foreign_keys=OFF');
  try {
    await sequelize.sync({ force });
  } finally {
    await sequelize.query('PRAGMA foreign_keys=ON');
  }
  await applyConstraints(sequelize);
}
