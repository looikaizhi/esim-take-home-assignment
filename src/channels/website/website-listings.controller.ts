import { Controller, Get, UseGuards } from '@nestjs/common';
import { listingDescription } from '../../catalog/listing-text.js';
import { readShopListings } from '../../catalog/shop-listings.js';
import { Database } from '../../shared/database.js';
import { WebsiteKeyGuard } from './website-key.guard.js';
import { websiteShop } from './website-shop.js';

@Controller('website/listings')
@UseGuards(WebsiteKeyGuard)
export class WebsiteListingsController {
  constructor(private readonly database: Database) {}

  /** What the website shows: every listing, and every option buyers have been shown a price for. */
  @Get()
  async list() {
    const shop = await websiteShop(this.database);
    const listings = await readShopListings(this.database, shop.id);
    return {
      listings: listings.map((listing) => ({
        code: listing.code,
        title: listing.title,
        description: listingDescription(Math.min(...listing.variations.map((v) => v.product.validityDays))),
        options: listing.variations.flatMap((v) =>
          v.publishedPriceMyr === null
            ? []
            : [
                {
                  sku: v.sku,
                  data: v.dataOption,
                  days: v.daysOption,
                  priceMyr: v.publishedPriceMyr.toFixed(2),
                  inStock: v.publishedInStock,
                },
              ],
        ),
      })),
    };
  }
}
