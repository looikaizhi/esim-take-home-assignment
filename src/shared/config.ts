import { z } from 'zod';
import type { Pricing } from '../pricing/target-price.js';
import type { Channel } from '../generated/prisma/enums.js';
import { Decimal } from './money.js';

const positiveNumber = z
  .string()
  .regex(/^\d+(\.\d+)?$/, 'must be a number such as 4.00')
  .transform((text) => new Decimal(text))
  .refine((value) => value.gt(0), 'must be more than 0');

const feeRate = z
  .string()
  .regex(/^0(\.\d+)?$/, 'must be a rate from 0 to below 1, such as 0.18')
  .transform((text) => new Decimal(text));

const variables = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must start with postgresql://'),
  PORT: z.string().regex(/^\d+$/, 'must be a whole number').transform(Number).pipe(z.number().max(65535)),
  WEBSITE_API_KEY: z.string().min(32, 'must be at least 32 characters'),
  ADMIN_PASSWORD: z.string().min(12, 'must be at least 12 characters'),
  PRICE_MARKUP: positiveNumber,
  USD_TO_MYR: positiveNumber,
  PROVIDER_BASE_URL: z.url({ protocol: /^https?$/ }),
  PROVIDER_ACCOUNT_ID: z.string().min(1),
  PROVIDER_SECRET: z.string().min(1),
  PUBLIC_URL: z.url({ protocol: /^https?$/ }),
  SHOPEE_BASE_URL: z.url({ protocol: /^https?$/ }),
  SHOPEE_AUTH_URL: z.url({ protocol: /^https?$/ }),
  SHOPEE_PARTNER_ID: z.string().regex(/^[1-9]\d*$/, 'must be a whole number').transform(Number),
  SHOPEE_PARTNER_KEY: z.string().min(1),
  LAZADA_BASE_URL: z.url({ protocol: /^https?$/ }),
  LAZADA_AUTH_URL: z.url({ protocol: /^https?$/ }),
  LAZADA_APP_KEY: z.string().regex(/^[1-9]\d*$/, 'must be a whole number'),
  LAZADA_APP_SECRET: z.string().min(1),
  ENCRYPTION_KEY: z.base64().refine((key) => Buffer.from(key, 'base64').length === 32, 'must be 32 bytes, in base64'),
  FEE_RATE_SHOPEE: feeRate,
  FEE_RATE_LAZADA: feeRate,
  FEE_RATE_WEBSITE: feeRate,
  ENCRYPTION_KEY_VERSION: z.string().regex(/^[1-9]\d*$/, 'must be a whole number from 1').transform(Number),
});

/** Also the injection token, which is why it is a class. */
export abstract class Config {
  abstract readonly databaseUrl: string;
  abstract readonly port: number;
  abstract readonly websiteApiKey: string;
  abstract readonly adminPassword: string;
  abstract readonly pricing: Pricing;
  abstract readonly provider: {
    baseUrl: string;
    accountId: string;
    /** Gets a token, and signs the provider's webhooks. */
    secret: string;
  };
  /** Where this system is reached from outside, such as https://esim.example.com: platforms call it there. */
  abstract readonly publicUrl: string;
  abstract readonly shopee: {
    /** Of the API, such as https://partner.shopeemobile.com. */
    baseUrl: string;
    /** Where a seller authorizes us, such as https://open.shopee.com/auth. */
    authUrl: string;
    partnerId: number;
    /** Signs our calls, and Shopee's pushes. */
    partnerKey: string;
  };
  abstract readonly lazada: {
    /** Of the API, such as https://api.lazada.com.my/rest. */
    baseUrl: string;
    /** Where a seller authorizes us and tokens are got, such as https://auth.lazada.com. */
    authUrl: string;
    appKey: string;
    /** Signs our calls, and Lazada's pushes. */
    appSecret: string;
  };
  /** Each channel's fee, as a share of what the buyer paid. */
  abstract readonly feeRates: Record<Channel, Decimal>;
  /** Encrypts buyer details and shop tokens. */
  abstract readonly encryption: { key: string; version: number };
}

/** Throws one error naming every variable that is missing or invalid, never its value. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = variables.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = String(issue.path[0]);
      return env[name] ? `${name} is invalid: ${issue.message}` : `${name} is missing`;
    });
    throw new Error(`Check the environment, see .env.example:\n  ${problems.join('\n  ')}`);
  }
  const { DATABASE_URL, PORT, WEBSITE_API_KEY, PRICE_MARKUP, USD_TO_MYR } = result.data;
  return {
    databaseUrl: DATABASE_URL,
    port: PORT,
    websiteApiKey: WEBSITE_API_KEY,
    adminPassword: result.data.ADMIN_PASSWORD,
    pricing: { markup: PRICE_MARKUP, usdToMyr: USD_TO_MYR },
    provider: {
      baseUrl: result.data.PROVIDER_BASE_URL.replace(/\/+$/, ''),
      accountId: result.data.PROVIDER_ACCOUNT_ID,
      secret: result.data.PROVIDER_SECRET,
    },
    publicUrl: result.data.PUBLIC_URL.replace(/\/+$/, ''),
    shopee: {
      baseUrl: result.data.SHOPEE_BASE_URL.replace(/\/+$/, ''),
      authUrl: result.data.SHOPEE_AUTH_URL,
      partnerId: result.data.SHOPEE_PARTNER_ID,
      partnerKey: result.data.SHOPEE_PARTNER_KEY,
    },
    lazada: {
      baseUrl: result.data.LAZADA_BASE_URL.replace(/\/+$/, ''),
      authUrl: result.data.LAZADA_AUTH_URL.replace(/\/+$/, ''),
      appKey: result.data.LAZADA_APP_KEY,
      appSecret: result.data.LAZADA_APP_SECRET,
    },
    feeRates: { SHOPEE: result.data.FEE_RATE_SHOPEE, LAZADA: result.data.FEE_RATE_LAZADA, WEBSITE: result.data.FEE_RATE_WEBSITE },
    encryption: { key: result.data.ENCRYPTION_KEY, version: result.data.ENCRYPTION_KEY_VERSION },
  };
}
