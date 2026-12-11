import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { BackgroundLoop } from './shared/background-loop.js';
import { loadConfigOrExit } from './shared/environment.js';
import { AppLogger } from './shared/logger.js';

const config = loadConfigOrExit();
const app = await NestFactory.create(AppModule.with(config), { logger: new AppLogger(), rawBody: true });
app.enableShutdownHooks();
await app.listen(config.port);
app.get(BackgroundLoop).start();
