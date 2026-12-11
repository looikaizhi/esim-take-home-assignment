import { Module } from '@nestjs/common';
import { WebsiteKeyGuard } from './website-key.guard.js';
import { WebsiteListingsController } from './website-listings.controller.js';

@Module({
  controllers: [WebsiteListingsController],
  providers: [WebsiteKeyGuard],
})
export class WebsiteModule {}
