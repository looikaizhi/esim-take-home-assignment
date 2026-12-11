import { readFileSync } from 'node:fs';
import { importProducts } from '../src/catalog/import-products.js';
import { parseProductList } from '../src/provider/product-list.js';
import { Database } from '../src/shared/database.js';
import { loadConfigOrExit } from '../src/shared/environment.js';

const database = new Database(loadConfigOrExit());
try {
  const products = parseProductList(JSON.parse(readFileSync('data/provider-products.json', 'utf8')));
  await importProducts(database, products);
  console.log(`Products in the database: ${await database.providerProduct.count()}`);
} finally {
  await database.$disconnect();
}
