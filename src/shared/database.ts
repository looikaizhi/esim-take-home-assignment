import { Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { Config } from './config.js';

@Injectable()
export class Database extends PrismaClient implements OnApplicationShutdown {
  constructor(config: Config) {
    super({ adapter: new PrismaPg({ connectionString: config.databaseUrl }) });
  }

  async onApplicationShutdown() {
    await this.$disconnect();
  }
}
