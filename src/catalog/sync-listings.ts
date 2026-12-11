import type { Prisma, ProviderProduct } from '../generated/prisma/client.js';
import { targetPriceMyr, type Pricing } from '../pricing/target-price.js';
import { checkListing, dataOption, listingCode, rulesFor, sku, type PricedOption } from './grouping.js';
import type { ChannelRules } from './grouping-rules.js';
import { channelNames, listingTitle } from './listing-text.js';
import { readShopListings } from './shop-listings.js';

interface Draft {
  listingId?: string;
  options: (PricedOption & { variationId?: string; productActive?: boolean })[]; // it has, and it gains
  added: { product: ProviderProduct; option: PricedOption & { sku: string } }[];
  /** Options whose product the provider replaced with an equal one: the SKU stays. */
  replaced: { variationId: string; productCode: string }[];
}

/**
 * Lists every active product the shop does not list yet, by the channel's rules. A listing that
 * exists only gains options: its code, title and options stay as they are. A product equal to one
 * the provider no longer sells takes over its option, under the same SKU. Throws, saving nothing,
 * when anything breaks a rule or a limit; with checkPrices false, the price limit is left to the
 * price publisher, which stops just that listing. Run it in a transaction, which a throw then rolls back, so
 * that several shops are saved together or not at all.
 */
export async function syncListings(
  db: Prisma.TransactionClient,
  shopCode: string,
  rules: ChannelRules,
  pricing: Pricing,
  { checkPrices }: { checkPrices: boolean } = { checkPrices: true },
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
          variationId: v.id,
          productActive: v.product.active,
          dataOption: v.dataOption,
          daysOption: v.daysOption,
          priceMyr: targetPriceMyr(v.product.netPriceUsd, v.priceOverrideMyr, pricing),
        })),
        added: [],
        replaced: [],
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
    const draft = drafts.get(code) ?? { options: [], added: [], replaced: [] };
    const retired = draft.options.find(
      (o) => o.variationId && o.productActive === false && o.dataOption === option.dataOption && o.daysOption === option.daysOption,
    );
    const sold = draft.options.find(
      (o) => o.variationId && o.productActive && o.dataOption === option.dataOption && o.daysOption === option.daysOption,
    );
    if (sold) continue; // another product sells this option already, under its SKU
    if (retired) {
      retired.productActive = true;
      retired.priceMyr = option.priceMyr;
      draft.replaced.push({ variationId: retired.variationId!, productCode: product.productCode });
      drafts.set(code, draft);
      continue;
    }
    draft.options.push(option);
    draft.added.push({ product, option });
    drafts.set(code, draft);
  }

  const growing = [...drafts].filter(([, draft]) => draft.added.length > 0 || draft.replaced.length > 0);
  for (const [code, draft] of growing) {
    const limits = checkPrices ? rules : { ...rules, maxPriceRatio: null };
    problems.push(...checkListing(channelNames[shop.channel], limits, code, draft.options));
  }
  if (problems.length > 0) {
    throw new Error(`Listings of shop ${shop.code} were not saved:\n  ${problems.join('\n  ')}`);
  }

  for (const [, draft] of growing) {
    for (const { variationId, productCode } of draft.replaced) {
      await db.listingVariation.update({ where: { id: variationId }, data: { productCode } });
    }
  }
  for (const [code, draft] of growing.filter(([, d]) => d.added.length > 0)) {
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
