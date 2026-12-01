import { AppError, notFound } from '../lib/errors.js';

export function toAppError(err) {
  if (err instanceof AppError) return err;
  if (err?.type === 'entity.parse.failed') {
    return new AppError(400, 'VALIDATION_ERROR', 'Malformed JSON body');
  }
  if (err?.type === 'entity.too.large') {
    return new AppError(400, 'VALIDATION_ERROR', 'Request body too large');
  }
  // SQLite trigger messages look like "SQLITE_CONSTRAINT: INVALID_TRANSITION" / "CHECK_FAILED:qty"
  // Sequelize wraps trigger aborts (SQLITE_CONSTRAINT) as unique/validation errors, so inspect
  // the underlying SQLite message BEFORE mapping by error class.
  const message = `${err?.message ?? ''} ${err?.parent?.message ?? ''} ${err?.original?.message ?? ''}`;
  if (message.includes('INVALID_TRANSITION')) {
    return new AppError(409, 'INVALID_TRANSITION', 'Invalid order status transition');
  }
  if (message.includes('CHECK_FAILED')) {
    return new AppError(409, 'CONSTRAINT_VIOLATION', 'Data constraint violated');
  }

  const name = err?.name;
  if (name === 'SequelizeUniqueConstraintError') {
    return new AppError(409, 'CONFLICT', 'Resource already exists');
  }
  if (name === 'SequelizeForeignKeyConstraintError') {
    return new AppError(409, 'CONFLICT', 'Operation conflicts with related resources');
  }
  return null;
}

export function apiNotFound(req, _res, next) {
  next(notFound(`Route ${req.method} ${req.path} not found`));
}

export function createErrorHandler({ logger }) {
  // Express identifies error middleware by arity (4 args).
  return (err, req, res, _next) => {
    const appError = toAppError(err);
    if (!appError) {
      logger.error('unhandled error', {
        requestId: req.id,
        method: req.method,
        path: req.path,
        error: err?.message,
        stack: err?.stack,
      });
      return res
        .status(500)
        .json({ error: { code: 'INTERNAL', message: 'Internal server error' } });
    }
    const body = { code: appError.code, message: appError.message };
    if (appError.details !== undefined) body.details = appError.details;
    res.status(appError.status).json({ error: body });
  };
}
