import { Module } from '@nestjs/common';
import { ProviderModule } from '../provider/provider.module.js';
import { ProductSync, ProductSyncJob } from './product-sync.js';

@Module({ imports: [ProviderModule], providers: [ProductSync, ProductSyncJob] })
export class CatalogModule {}
