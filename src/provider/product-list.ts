import { z } from 'zod';
import type { ProductType } from '../generated/prisma/enums.js';
import { parseMoney, type Decimal } from '../shared/money.js';

export interface ProviderProductData {
  productCode: string;
  name: string;
  productType: ProductType;
  destination: string; // CN, TH, SG, VN, HK-MO
  quotaGb: number | null; // per day or in total; null = unlimited
  usageDays: number;
  validityDays: number;
  netPriceUsd: Decimal;
  raw: RawProduct;
}

type RawProduct = z.infer<typeof rawProductSchema>;

const rawProductSchema = z.record(z.string(), z.json());

const responseSchema = z.object({ code: z.string(), msg: z.string(), data: z.json().optional() });

const listSchema = z.object({ total: z.number(), list: z.array(rawProductSchema) });

const costSchema = z.union([z.number(), z.string()]).transform((value, context) => {
  try {
    const cost = parseMoney(value);
    if (cost.gt(0)) return cost;
    context.addIssue('must be more than 0');
  } catch (error) {
    context.addIssue((error as Error).message);
  }
  return z.NEVER;
});

const commonFields = z.object({
  productCode: z.string().min(1),
  productName: z.string().min(1),
  countryCodeList: z.array(z.string().min(1)).min(1),
  netPrice: costSchema,
  usagePeriod: z.int().positive(),
  validityPeriod: z.int().positive(),
});

const productSchema = z.discriminatedUnion('productType', [
  commonFields.extend({
    productType: z.literal('DAILY_PACK'),
    highSpeed: z.string().regex(/^[1-9]\d*GB$/, 'must be whole GB, such as 1GB').nullish(), // absent = unlimited
  }),
  commonFields.extend({
    productType: z.literal('DATA_PACK'),
    dataTotal: z.int().positive(),
    dataUnit: z.literal('GB'),
  }),
]);

/** Reads one page of a products/list response. One bad product rejects the page. */
export function parseProductPage(response: unknown): { total: number; products: ProviderProductData[] } {
  const { code, msg, data } = read(responseSchema, response, 'Product list');
  if (code !== '0000') throw new Error(`Product list was refused with ${code}: ${msg}`);
  const { total, list } = read(listSchema, data, 'Product list');
  return { total, products: list.map(toProduct) };
}

/** Reads a products/list response that holds the whole catalogue, such as the assignment's file. */
export function parseProductList(response: unknown): ProviderProductData[] {
  const { total, products } = parseProductPage(response);
  if (products.length !== total) throw new Error(`Product list holds ${products.length} of ${total} products`);
  return products;
}

function toProduct(raw: RawProduct): ProviderProductData {
  const product = read(productSchema, raw, `Product ${raw.productCode}`);
  return {
    productCode: product.productCode,
    name: product.productName,
    productType: product.productType,
    destination: product.countryCodeList.toSorted().join('-'),
    quotaGb: product.productType === 'DATA_PACK' ? product.dataTotal : dailyQuotaGb(product.highSpeed),
    usageDays: product.usagePeriod,
    validityDays: product.validityPeriod,
    netPriceUsd: product.netPrice,
    raw,
  };
}

function dailyQuotaGb(highSpeed: string | null | undefined): number | null {
  return highSpeed ? Number.parseInt(highSpeed, 10) : null;
}

function read<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`${what} is invalid: ${z.prettifyError(result.error).replace(/\s*\n\s*/g, ' ')}`);
  return result.data;
}
