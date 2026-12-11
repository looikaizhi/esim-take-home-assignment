import type { Prisma, ProviderProduct } from '../generated/prisma/client.js';
import { targetPriceMyr, type Pricing } from '../pricing/target-price.js';
import { checkListing, dataOption, listingCode, rulesFor, sku, type PricedOption } from './grouping.js';
import type { ChannelRules } from './grouping-rules.js';
import { channelNames, listingTitle } from './listing-text.js';
import { readShopListings } from './shop-listings.js';

interface Draft {
  listingId?: string;
  options: PricedOption[]; // the options it has, and those it gains
  added: { product: ProviderProduct; option: PricedOption & { sku: string } }[];
}

/**
 * Lists every active product the shop does not list yet, by the channel's rules. A listing that
 * exists only gains options: its code, title and options stay as they are. Throws, saving nothing,
 * when anything breaks a rule or a limit. Run it in a transaction, which a throw then rolls back, so
 * that several shops are saved together or not at all.
 */
export async function syncListings(
  db: Prisma.TransactionClient,
  shopCode: string,
  rules: ChannelRules,
  pricing: Pricing,
): Promise<void> {
  const shop = await db.shop.findUniqueOrThrow({ where: { code: shopCode } });
  const existing = await readShopListings(db, shop.id);
  const listed = new Set(existing.flatMap((listing) => listing.variations.map((v) => v.productCode)));
  const products = await db.providerProduct.findMany({ where: { active: true }, orderBy: { productCode: 'asc' } });

  const drafts = new Map<string, Draft>(
    existing.map((listing) => [
      listing.code,
      {
        listingId: listing.id,
        options: listing.variations.map((v) => ({
          dataOption: v.dataOption,
          daysOption: v.daysOption,
          priceMyr: targetPriceMyr(v.product.netPriceUsd, v.priceOverrideMyr, pricing),
        })),
        added: [],
      },
    ]),
  );

  const problems: string[] = [];
  for (const product of products.filter((p) => !listed.has(p.productCode))) {
    const matches = rulesFor(product, rules.listings).map((rule) => listingCode(product.destination, rule));
    const [code] = matches;
    if (!code) {
      problems.push(`Product ${product.productCode} fits no listing: add a band for it`);
      continue;
    }
    if (matches.length > 1) {
      problems.push(`Product ${product.productCode} fits more than one listing: ${matches.sort().join(', ')}`);
      continue;
    }
    const option = {
      sku: sku(shop.code, product),
      dataOption: dataOption(product),
      daysOption: product.usageDays,
      priceMyr: targetPriceMyr(product.netPriceUsd, null, pricing),
    };
    const draft = drafts.get(code) ?? { options: [], added: [] };
    draft.options.push(option);
    draft.added.push({ product, option });
    drafts.set(code, draft);
  }

  const growing = [...drafts].filter(([, draft]) => draft.added.length > 0);
  for (const [code, draft] of growing) {
    problems.push(...checkListing(channelNames[shop.channel], rules, code, draft.options));
  }
  if (problems.length > 0) {
    throw new Error(`Listings of shop ${shop.code} were not saved:\n  ${problems.join('\n  ')}`);
  }

  for (const [code, draft] of growing) {
    const listingId =
      draft.listingId ??
      (
        await db.listing.create({
          data: { shopId: shop.id, code, title: listingTitle(draft.added.map((a) => a.product)) },
        })
      ).id;
    await db.listingVariation.createMany({
      data: draft.added.map(({ product, option }) => ({
        listingId,
        sku: option.sku,
        dataOption: option.dataOption,
        daysOption: option.daysOption,
        productCode: product.productCode,
        // The website shows our price as soon as we set it; a marketplace only once it has accepted it.
        publishedPriceMyr: shop.channel === 'WEBSITE' ? option.priceMyr : null,
      })),
    });
  }
}
