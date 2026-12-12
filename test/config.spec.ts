import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/shared/config.js';
import { Decimal } from '../src/shared/money.js';

const complete = {
  DATABASE_URL: 'postgresql://esim:secret@127.0.0.1:5433/esim',
  PORT: '3100',
  WEBSITE_API_KEY: 'a-key-of-at-least-32-characters-x',
  ADMIN_PASSWORD: 'a-long-password',
  PRICE_MARKUP: '1.5',
  USD_TO_MYR: '4.4321',
  PROVIDER_BASE_URL: 'http://127.0.0.1:3200/openapi/',
  PROVIDER_ACCOUNT_ID: 'CHANNEL_001',
  PROVIDER_SECRET: 'provider-secret',
  PUBLIC_URL: 'https://esim.example.com/',
  SHOPEE_BASE_URL: 'http://127.0.0.1:3300/',
  SHOPEE_AUTH_URL: 'http://127.0.0.1:3300/auth',
  SHOPEE_PARTNER_ID: '2001887',
  SHOPEE_PARTNER_KEY: 'shopee-key',
  LAZADA_BASE_URL: 'http://127.0.0.1:3400/rest/',
  LAZADA_AUTH_URL: 'http://127.0.0.1:3400',
  LAZADA_APP_KEY: '102030',
  LAZADA_APP_SECRET: 'lazada-secret',
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  ENCRYPTION_KEY_VERSION: '2',
  FEE_RATE_SHOPEE: '0.18',
  FEE_RATE_LAZADA: '0.08',
  FEE_RATE_WEBSITE: '0.03',
};

describe('loadConfig', () => {
  it('reads a complete environment', () => {
    expect(loadConfig(complete)).toEqual({
      databaseUrl: 'postgresql://esim:secret@127.0.0.1:5433/esim',
      port: 3100,
      websiteApiKey: 'a-key-of-at-least-32-characters-x',
      adminPassword: 'a-long-password',
      pricing: { markup: new Decimal('1.5'), usdToMyr: new Decimal('4.4321') },
      provider: { baseUrl: 'http://127.0.0.1:3200/openapi', accountId: 'CHANNEL_001', secret: 'provider-secret' },
      publicUrl: 'https://esim.example.com',
      shopee: { baseUrl: 'http://127.0.0.1:3300', authUrl: 'http://127.0.0.1:3300/auth', partnerId: 2001887, partnerKey: 'shopee-key' },
      lazada: { baseUrl: 'http://127.0.0.1:3400/rest', authUrl: 'http://127.0.0.1:3400', appKey: '102030', appSecret: 'lazada-secret' },
      encryption: { key: Buffer.alloc(32, 7).toString('base64'), version: 2 },
      feeRates: { SHOPEE: new Decimal('0.18'), LAZADA: new Decimal('0.08'), WEBSITE: new Decimal('0.03') },
    });
  });

  it.each(['DATABASE_URL', 'PORT', 'WEBSITE_API_KEY', 'ADMIN_PASSWORD', 'PRICE_MARKUP', 'USD_TO_MYR', 'PROVIDER_BASE_URL', 'PROVIDER_ACCOUNT_ID', 'PROVIDER_SECRET', 'PUBLIC_URL', 'SHOPEE_BASE_URL', 'SHOPEE_AUTH_URL', 'SHOPEE_PARTNER_ID', 'SHOPEE_PARTNER_KEY', 'LAZADA_BASE_URL', 'LAZADA_AUTH_URL', 'LAZADA_APP_KEY', 'LAZADA_APP_SECRET', 'ENCRYPTION_KEY', 'ENCRYPTION_KEY_VERSION', 'FEE_RATE_SHOPEE', 'FEE_RATE_LAZADA', 'FEE_RATE_WEBSITE'])('names %s when it is missing or empty', (name) => {
    expect(() => loadConfig({ ...complete, [name]: undefined })).toThrow(`${name} is missing`);
    expect(() => loadConfig({ ...complete, [name]: '' })).toThrow(`${name} is missing`);
  });

  it('names every missing variable at once', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL is missing[^]*PORT is missing/);
  });

  it.each([
    ['DATABASE_URL', 'mysql://secret@host/db'],
    ['PORT', 'abc'],
    ['PORT', '99999'],
    ['WEBSITE_API_KEY', 'too-short'],
    ['ADMIN_PASSWORD', 'tiny'],
    ['PRICE_MARKUP', '1,5'],
    ['PRICE_MARKUP', '0.00'],
    ['USD_TO_MYR', '-4'],
    ['USD_TO_MYR', 'abc'],
    ['PROVIDER_BASE_URL', 'ftp://provider.example'],
    ['ENCRYPTION_KEY', Buffer.alloc(16, 7).toString('base64')],
    ['ENCRYPTION_KEY_VERSION', '0'],
    ['FEE_RATE_SHOPEE', '1.5'],
  ])('names %s when it is invalid, without printing its value', (name, value) => {
    const load = () => loadConfig({ ...complete, [name]: value });
    expect(load).toThrow(`${name} is invalid`);
    expect(load).not.toThrow(value);
  });
});
