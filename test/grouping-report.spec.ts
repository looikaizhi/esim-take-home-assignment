import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { seedCatalogue } from '../prisma/seed-catalogue.js';
import { renderGroupingReport } from '../src/catalog/grouping-report.js';
import { testPricing } from './support/app.js';
import { useTestDatabase } from './support/database.js';

const db = useTestDatabase();

it('docs/listing-grouping.md is what `npm run seed` writes today', async () => {
  await seedCatalogue(db, JSON.parse(readFileSync('data/provider-products.json', 'utf8')), testPricing);

  const report = await renderGroupingReport(db, testPricing);

  // Out of date: run `npm run seed` and commit the file.
  expect(report).toBe(readFileSync('docs/listing-grouping.md', 'utf8'));

  // The README repeats some of it.
  const readme = readFileSync('README.md', 'utf8');
  for (const row of ['Listings', 'Products listed', 'Largest listing', 'Widest price range']) {
    const line = report.split('\n').find((l) => l.startsWith(`| ${row} |`));
    expect(readme, row).toContain(line);
  }
  for (const range of readme.match(/\d+\.\d+× – \d+\.\d+×/g) ?? []) expect(report).toContain(range);
  // Every figure in it comes from the data, so check a few by hand.
  expect(report).toContain('| Listings | 36 | 16 | 10 |');
  expect(report).toContain('| Largest listing | 30 options (limit 50) | 45 options (limit 60) | 120 options (no limit) |');
  // 122.88 / 20.52 = 5.988; 235.80 / 4.68 = 50.384; 526.56 / 6.60 = 79.781
  expect(report).toContain('| Widest price range | 5.99× (limit 7×) | 50.38× (no limit) | 79.78× (no limit) |');
});
