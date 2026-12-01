import { ZodError } from 'zod';
import { AppError } from '../lib/errors.js';

// validate({ params, query, body, headers }) -> parsed values land in req.valid.*
// (Express 5: req.query is read-only, so we never write back to it.)
export function validate(schemas) {
  return (req, _res, next) => {
    const valid = {};
    const details = [];
    for (const part of ['params', 'query', 'body', 'headers']) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(part === 'body' ? (req.body ?? {}) : req[part]);
      if (result.success) valid[part] = result.data;
      else details.push(...zodDetails(result.error, part));
    }
    if (details.length) {
      return next(new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', details));
    }
    req.valid = { ...req.valid, ...valid };
    next();
  };
}

export function zodDetails(error, prefix) {
  return error.issues.map((issue) => ({
    path: [prefix, ...issue.path].filter((p) => p !== undefined).join('.'),
    message: issue.message,
  }));
}

export { ZodError };
