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
    env: { DATABASE_URL: databaseUrl },
  },
});
