import { Body, Controller, Get, HttpCode, Param, Post, Query, UseFilters, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { listingData } from '../pricing/listing-prices.js';
import { PricingAdmin } from '../pricing/pricing-admin.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { parseBody } from '../shared/parse-body.js';
import { AdminGuard } from './admin.guard.js';
import type { ListingDetail, ListingSummary, PriceChange, ShopOption } from './api.js';
import { listingDetail, listingSummary, priceChanges } from './listing-views.js';
import { RefusedFilter } from './refused.filter.js';

const listQuery = z.object({ shop: z.string().min(1) });
const price = z.object({ priceMyr: z.string().nullable() });
const approval = z.object({ prices: z.array(z.object({ variationId: z.string().min(1), priceMyr: z.string() })).min(1) });

/** Listings, and their prices. */
@Controller('admin/api')
@UseGuards(AdminGuard)
@UseFilters(RefusedFilter)
export class AdminListingsController {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly pricing: PricingAdmin,
  ) {}

  @Get('shops')
  async shops(): Promise<ShopOption[]> {
    const shops = await this.database.shop.findMany({ orderBy: [{ channel: 'asc' }, { code: 'asc' }] });
    return shops.map(({ code, name, channel }) => ({ code, name, channel }));
  }

  /** A shop's listings. */
  @Get('listings')
  async list(@Query() query: unknown): Promise<ListingSummary[]> {
    const { shop } = parseBody(listQuery, query);
    const listings = await this.database.listing.findMany({ where: { shop: { code: shop } }, include: listingData, orderBy: { code: 'asc' } });
    return listings.map((listing) => listingSummary(listing, this.config));
  }

  @Get('listings/:id')
  async show(@Param('id') id: string): Promise<ListingDetail> {
    const listing = await this.database.listing.findUniqueOrThrow({ where: { id }, include: listingData });
    return listingDetail(listing, this.config);
  }

  /** Every price that waits for approval, in every shop. */
  @Get('price-changes')
  async priceChanges(): Promise<PriceChange[]> {
    const listings = await this.database.listing.findMany({ include: listingData, orderBy: [{ code: 'asc' }, { shopId: 'asc' }] });
    return listings.flatMap((listing) => priceChanges(listing, this.config));
  }

  @Post('price-changes/approve')
  @HttpCode(204)
  approve(@Body() body: unknown): Promise<void> {
    return this.pricing.approve(parseBody(approval, body).prices);
  }

  /** null: the default price again. */
  @Post('variations/:id/price')
  @HttpCode(204)
  setPrice(@Param('id') id: string, @Body() body: unknown): Promise<void> {
    return this.pricing.setOverride(id, parseBody(price, body).priceMyr);
  }

  /** Sends a listing's prices and stock to its channel again, now. */
  @Post('listings/:id/publish')
  @HttpCode(204)
  publish(@Param('id') id: string): Promise<void> {
    return this.pricing.publish(id);
  }
}
