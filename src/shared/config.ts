import { z } from 'zod';
import type { Pricing } from '../pricing/target-price.js';
import { Decimal } from './money.js';

const positiveNumber = z
  .string()
  .regex(/^\d+(\.\d+)?$/, 'must be a number such as 4.00')
  .transform((text) => new Decimal(text))
  .refine((value) => value.gt(0), 'must be more than 0');

const variables = z.object({
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'must start with postgresql://'),
  PORT: z.string().regex(/^\d+$/, 'must be a whole number').transform(Number).pipe(z.number().max(65535)),
  WEBSITE_API_KEY: z.string().min(32, 'must be at least 32 characters'),
  PRICE_MARKUP: positiveNumber,
  USD_TO_MYR: positiveNumber,
  PROVIDER_SECRET: z.string().min(1),
});

/** Also the injection token, which is why it is a class. */
export abstract class Config {
  abstract readonly databaseUrl: string;
  abstract readonly port: number;
  abstract readonly websiteApiKey: string;
  abstract readonly pricing: Pricing;
  /** Signs the provider's webhooks. */
  abstract readonly providerSecret: string;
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
  const { DATABASE_URL, PORT, WEBSITE_API_KEY, PRICE_MARKUP, USD_TO_MYR, PROVIDER_SECRET } = result.data;
  return {
    databaseUrl: DATABASE_URL,
    port: PORT,
    websiteApiKey: WEBSITE_API_KEY,
    pricing: { markup: PRICE_MARKUP, usdToMyr: USD_TO_MYR },
    providerSecret: PROVIDER_SECRET,
  };
}
