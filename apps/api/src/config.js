const int = (value, fallback) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};
const bool = (value, fallback) =>
  value === undefined || value === '' ? fallback : value === 'true';

export function loadConfig(overrides = {}, env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';
  if (isProd && !env.JWT_SECRET && !overrides.jwt?.secret) {
    throw new Error('JWT_SECRET is required in production');
  }
  const port = int(env.PORT, 3000);

  const base = {
    nodeEnv,
    isProd,
    port,
    publicBaseUrl: env.PUBLIC_BASE_URL || `http://localhost:${port}`,
    db: { storage: env.DB_STORAGE || './data/dev.sqlite' },
    jwt: { secret: env.JWT_SECRET || 'dev-only-insecure-secret', ttl: env.JWT_TTL || '2h' },
    supplier: {
      baseUrl: env.SUPPLIER_BASE_URL || 'http://localhost:4001',
      webhookSecret: env.SUPPLIER_WEBHOOK_SECRET || 'dev-webhook-secret',
      timeoutMs: int(env.SUPPLIER_TIMEOUT_MS, 2000),
      maxAttempts: int(env.SUPPLIER_MAX_ATTEMPTS, 4),
      baseDelayMs: int(env.SUPPLIER_BASE_DELAY_MS, 500),
      maxDelayMs: int(env.SUPPLIER_MAX_DELAY_MS, 8000),
      leaseMs: int(env.SUPPLIER_LEASE_MS, 30000),
    },
    dispatcher: {
      enabled: bool(env.DISPATCHER_ENABLED, true),
      intervalMs: int(env.DISPATCHER_INTERVAL_MS, 500),
    },
    loginRateLimit: {
      windowMs: int(env.LOGIN_RATE_LIMIT_WINDOW_MS, 60_000),
      max: int(env.LOGIN_RATE_LIMIT_MAX, 10),
    },
    staticDir: env.STATIC_DIR || '',
    seed: int(env.SEED, 42),
  };

  // Deep merge on the nested sections so tests can override a single key.
  const merged = { ...base, ...overrides };
  for (const key of ['db', 'jwt', 'supplier', 'dispatcher', 'loginRateLimit']) {
    merged[key] = { ...base[key], ...(overrides[key] ?? {}) };
  }
  return merged;
}
