import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { Config } from './config.js';

@Injectable()
export class Database extends PrismaClient implements OnApplicationShutdown {
  constructor(config: Config) {
    // 20 connections: bursts of requests wait less for one. PostgreSQL allows 100 by default.
    super({ adapter: new PrismaPg({ connectionString: config.databaseUrl, max: 20 }) });
  }

  async onApplicationShutdown() {
    await this.$disconnect();
  }
}
