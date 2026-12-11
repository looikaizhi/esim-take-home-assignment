import { describe, expect, it } from 'vitest';
import { Secrets } from '../src/shared/secrets.js';

const key = (byte: number) => Buffer.alloc(32, byte).toString('base64');
const secrets = new Secrets({ encryption: { key: key(1), version: 3 } } as never);

describe('secrets', () => {
  it('encrypts so that only the key reads it back', () => {
    const sealed = secrets.encrypt('Siti binti Ahmad, +60 12-345 6789');

    expect(sealed).not.toContain('Siti');
    expect(secrets.encrypt('Siti binti Ahmad, +60 12-345 6789')).not.toBe(sealed); // a new nonce each time
    expect(secrets.decrypt(sealed, 3)).toBe('Siti binti Ahmad, +60 12-345 6789');
    expect(secrets.keyVersion).toBe(3);
  });

  it('refuses text that was changed, or sealed under another key version', () => {
    const sealed = secrets.encrypt('buyer@example.com');
    const changed = Buffer.from(sealed, 'base64');
    changed[changed.length - 1]! ^= 1;

    expect(() => secrets.decrypt(changed.toString('base64'), 3)).toThrow();
    expect(() => secrets.decrypt(sealed, 2)).toThrow('key version 2');
  });

  it('hashes a buyer id the same way every time, and differently under another key', () => {
    const other = new Secrets({ encryption: { key: key(2), version: 1 } } as never);

    expect(secrets.hashBuyerId('SHOPEE', 'buyer-1')).toBe(secrets.hashBuyerId('SHOPEE', 'buyer-1'));
    expect(secrets.hashBuyerId('SHOPEE', 'buyer-1')).not.toBe(secrets.hashBuyerId('SHOPEE', 'buyer-2'));
    expect(secrets.hashBuyerId('SHOPEE', 'buyer-1')).not.toBe(secrets.hashBuyerId('LAZADA', 'buyer-1'));
    expect(secrets.hashBuyerId('SHOPEE', 'buyer-1')).not.toBe(other.hashBuyerId('SHOPEE', 'buyer-1'));
  });
});
