import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { readFileSync } from 'node:fs';
import { Database } from '../../src/shared/database.js';
import { loadConfigOrExit } from '../../src/shared/environment.js';
import { AppLogger } from '../../src/shared/logger.js';
import { migrateDatabase } from '../../prisma/scratch-database.js';
import { seedCatalogue } from '../../prisma/seed-catalogue.js';
import { StudioModule } from './module.js';
import { Markets } from './markets.js';
import { Simulator } from './provider.js';

const base = loadConfigOrExit();
const url = new URL(base.databaseUrl);
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Showcase requires a local PostgreSQL database.');
url.pathname += '_showcase';
const port = Number(process.env.SHOWCASE_PORT ?? 3150);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SHOWCASE_PORT');
const publicUrl = 'http://127.0.0.1:' + port;
const name = url.pathname.slice(1);
if (!/^[a-zA-Z0-9_-]{1,63}$/.test(name)) throw new Error('Invalid showcase database name.');
const maintenance = new URL(url);
maintenance.pathname = '/postgres';
const server = new Database({ ...base, databaseUrl: maintenance.href });
try {
  const rows = await server.$queryRaw<{ datname: string }[]>`SELECT datname FROM pg_database WHERE datname=${name}`;
  if (!rows.length) await server.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
} finally {
  await server.$disconnect();
}
migrateDatabase(url.href);
const simulator = new Simulator();
await simulator.start(base.provider);
simulator.fake.options.callbackUrl = publicUrl + '/webhooks/provider';
const markets = new Markets();
const config = {
  ...base,
  ...(await markets.start(base)),
  databaseUrl: url.href,
  port,
  publicUrl,
  provider: { ...base.provider, baseUrl: simulator.fake.url },
};

const app = await NestFactory.create<NestExpressApplication>(StudioModule.with(config, simulator, markets), {
  rawBody: true,
  logger: new AppLogger(),
});
try {
  await seedCatalogue(app.get(Database), JSON.parse(readFileSync('data/provider-products.json', 'utf8')), config.pricing);
  await markets.connect(app, publicUrl);
  app.useStaticAssets('dist/admin-ui', { prefix: '/admin' });
  app.useStaticAssets('dist/studio', { prefix: '/studio' });
  await app.listen(port, '127.0.0.1');
  console.log('Showcase ready: ' + publicUrl + '/studio/');
  const stop = async () => {
    await Promise.all([simulator.fake.close(), markets.close()]);
    await app.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error) {
  await Promise.all([simulator.fake.close(), markets.close()]);
  await app.close();
  throw error;
}
