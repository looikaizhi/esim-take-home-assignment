import { migrateDatabase } from '../../prisma/scratch-database.js';

// Creates the test database if it does not exist yet.
export default function migrate() {
  migrateDatabase(process.env.TEST_DATABASE_URL!); // checked by vitest.config.ts
}
