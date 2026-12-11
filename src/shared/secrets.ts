import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Config } from './config.js';

/**
 * Encrypts what must not be stored in clear, such as buyer details and shop tokens: AES-256-GCM
 * with the key from the environment. Rows keep the key version they were sealed with, so that the
 * key can be replaced; production would keep the key in a KMS.
 */
@Injectable()
export class Secrets {
  readonly keyVersion: number;
  private readonly key: Buffer;
  private readonly hashKey: Buffer;

  constructor(config: Config) {
    this.key = Buffer.from(config.encryption.key, 'base64');
    this.keyVersion = config.encryption.version;
    // A key of its own for hashing, derived so that the two uses never share one.
    this.hashKey = Buffer.from(hkdfSync('sha256', this.key, '', 'buyer-id-hash', 32));
  }

  /** base64 of nonce, tag and ciphertext. */
  encrypt(text: string): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), sealed]).toString('base64');
  }

  decrypt(text: string, keyVersion: number): string {
    if (keyVersion !== this.keyVersion) throw new Error(`No key for key version ${keyVersion}`);
    const bytes = Buffer.from(text, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  }

  /** Finds a buyer's earlier orders without storing who they are. */
  hashBuyerId(channel: string, buyerId: string): string {
    return createHmac('sha256', this.hashKey).update(`${channel}:${buyerId}`).digest('hex');
  }
}
