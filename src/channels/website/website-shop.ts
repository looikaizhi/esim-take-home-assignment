import type { Shop } from '../../generated/prisma/client.js';
import type { Database } from '../../shared/database.js';

/** The website is one shop. */
export function websiteShop(database: Database): Promise<Shop> {
  return database.shop.findFirstOrThrow({ where: { channel: 'WEBSITE' } });
}
