import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { requireTestDatabase } from './test/support/test-database.js';

if (existsSync('.env')) process.loadEnvFile('.env');

// Throws, so no test runs, when this is not a test database.
const databaseUrl = requireTestDatabase(process.env.TEST_DATABASE_URL);

export default defineConfig({
  test: {
    include: ['test/**/*.spec.ts'],
    globalSetup: 'test/support/migrate.ts',
    // All files share one database.
    fileParallelism: false,
    // Each test starts the system on a real database, and often fake platforms over HTTP: under
    // 1.2 s on a quiet machine, but over Vitest's 5 s and 10 s defaults on a busy one.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    env: { DATABASE_URL: databaseUrl },
  },
});
