import { describe, it, expect } from 'vitest';
import { toAppError } from '../../src/middleware/errorHandler.js';
import { AppError } from '../../src/lib/errors.js';

describe('toAppError', () => {
  it('passes AppError through untouched', () => {
    const err = new AppError(418, 'TEAPOT', 'short and stout');
    expect(toAppError(err)).toBe(err);
  });

  it('maps Sequelize unique and foreign-key errors to 409 CONFLICT', () => {
    for (const name of ['SequelizeUniqueConstraintError', 'SequelizeForeignKeyConstraintError']) {
      expect(toAppError({ name, message: 'Validation error' })).toMatchObject({
        status: 409,
        code: 'CONFLICT',
      });
    }
  });

  it('reads the SQLite trigger message even when Sequelize wraps it as a unique error', () => {
    const wrapped = {
      name: 'SequelizeUniqueConstraintError',
      message: 'Validation error',
      parent: { message: 'SQLITE_CONSTRAINT: INVALID_TRANSITION' },
    };
    expect(toAppError(wrapped)).toMatchObject({ status: 409, code: 'INVALID_TRANSITION' });
    expect(toAppError({ message: 'CHECK_FAILED:qty' })).toMatchObject({
      status: 409,
      code: 'CONSTRAINT_VIOLATION',
    });
  });

  it('malformed JSON and oversized bodies are 400; anything unknown is left for the 500 handler', () => {
    expect(toAppError({ type: 'entity.parse.failed' })).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(toAppError({ type: 'entity.too.large' })).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(toAppError(new Error('boom'))).toBeNull();
  });
});
