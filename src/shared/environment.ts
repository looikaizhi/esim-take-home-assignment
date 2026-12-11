import { existsSync } from 'node:fs';
import { loadConfig, type Config } from './config.js';

/** For the programs we start by hand: reads .env, and ends with a plain message if it is incomplete. */
export function loadConfigOrExit(): Config {
  if (existsSync('.env')) process.loadEnvFile('.env');
  try {
    return loadConfig(process.env);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
