import { execSync } from 'node:child_process';
import type { PrismaClient } from '../src/generated/prisma/client.js';

/** Creates the database if it does not exist yet, and brings its tables up to date. */
export function migrateDatabase(databaseUrl: string): void {
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: ['ignore', 'ignore', 'pipe'], // an error it throws says what went wrong
  });
}

/** Deletes every row. Refuses unless the database's name says that it is there for that. */
export async function emptyDatabase(db: PrismaClient): Promise<void> {
  const [current] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (!/_(test|demo)$/.test(current!.name)) {
    throw new Error(`Refusing to empty database "${current!.name}": its name must end in _test or _demo.`);
  }
  const [tables] = await db.$queryRaw<{ list: string }[]>`
    SELECT string_agg(quote_ident(tablename), ', ') AS list
    FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(`TRUNCATE ${tables!.list} CASCADE`);
}
