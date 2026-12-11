import { readFileSync, writeFileSync } from 'node:fs';
import { renderGroupingReport } from '../src/catalog/grouping-report.js';
import { Database } from '../src/shared/database.js';
import { loadConfigOrExit } from '../src/shared/environment.js';
import { seedCatalogue } from './seed-catalogue.js';

const config = loadConfigOrExit();
const database = new Database(config);
try {
  await seedCatalogue(database, JSON.parse(readFileSync('data/provider-products.json', 'utf8')), config.pricing);
  writeFileSync('docs/listing-grouping.md', await renderGroupingReport(database, config.pricing));

  const shops = await database.shop.findMany({ include: { listings: { include: { _count: { select: { variations: true } } } } }, orderBy: { code: 'asc' } });
  console.log(`Products: ${await database.providerProduct.count()}`);
  for (const shop of shops) {
    const options = shop.listings.reduce((sum, listing) => sum + listing._count.variations, 0);
    console.log(`Shop ${shop.code}: ${shop.listings.length} listings, ${options} options`);
  }
  console.log('Wrote docs/listing-grouping.md');
} finally {
  await database.$disconnect();
}
