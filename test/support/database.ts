import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeEach } from 'vitest';
import { emptyDatabase } from '../../prisma/scratch-database.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { requireTestDatabase } from './test-database.js';

/** Call at the top of a test file: gives it the test database, emptied before each test. */
export function useTestDatabase(): PrismaClient {
  const connectionString = requireTestDatabase(process.env.DATABASE_URL);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

  beforeEach(() => emptyDatabase(db));
  afterAll(() => db.$disconnect());

  return db;
}
