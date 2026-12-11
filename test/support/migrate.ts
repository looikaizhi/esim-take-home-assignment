import { execSync } from 'node:child_process';

// Creates the test database if it does not exist yet.
export default function migrate() {
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}
