import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeEach } from 'vitest';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { requireTestDatabase } from './test-database.js';

/** Call at the top of a test file: gives it the test database, emptied before each test. */
export function useTestDatabase(): PrismaClient {
  const connectionString = requireTestDatabase(process.env.DATABASE_URL);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

  beforeEach(async () => {
    const tables = await db.$queryRaw<{ list: string }[]>`
      SELECT string_agg(quote_ident(tablename), ', ') AS list
      FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
    await db.$executeRawUnsafe(`TRUNCATE ${tables[0]!.list} CASCADE`);
  });
  afterAll(() => db.$disconnect());

  return db;
}
