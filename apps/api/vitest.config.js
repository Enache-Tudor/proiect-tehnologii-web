import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    pool: 'forks',
    include: ['test/**/*.test.js'],
    testTimeout: 20000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      include: ['src/**'],
      // seed.js and server.js are entry-point scripts (not unit-testable); see docs/testing.md
      exclude: ['src/db/seed.js', 'src/server.js'],
      thresholds: { statements: 70, branches: 60 },
    },
  },
});
