import { loadConfigOrExit } from '../src/shared/environment.js';
import { runDemo } from './run-demo.js';

/** Runs the demo in a database of its own, next to the system's, which it empties first. */
const config = loadConfigOrExit();
const databaseUrl = new URL(config.databaseUrl);
databaseUrl.pathname += '_demo';
try {
  await runDemo({ ...config, databaseUrl: databaseUrl.href }, console.log);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  console.error('The demo stopped. Is the database running? Start it with: npm run db:up');
  process.exitCode = 1;
}
