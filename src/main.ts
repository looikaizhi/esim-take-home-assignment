import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { BackgroundLoop } from './shared/background-loop.js';
import { loadConfigOrExit } from './shared/environment.js';
import { AppLogger } from './shared/logger.js';

const config = loadConfigOrExit();
const app = await NestFactory.create<NestExpressApplication>(AppModule.with(config), { logger: new AppLogger(), rawBody: true });
app.enableShutdownHooks();
app.useStaticAssets('dist/admin-ui', { prefix: '/admin' });
await app.listen(config.port);
app.get(BackgroundLoop).start();
