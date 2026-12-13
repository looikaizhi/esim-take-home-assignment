import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';

const HOUR = 60 * 60 * 1000;
const COOKIE = 'admin_session';
const LASTS_MS = 12 * HOUR;
const MAX_FAILURES = 10;
const FAILURES_FORGOTTEN_MS = 15 * 60 * 1000;
/** Addresses remembered, those that sent a wrong password last: a bound on memory, whatever comes. */
const MAX_ADDRESSES = 10_000;

/**
 * The one admin's sessions. A session is a cookie with the time it ends, signed: nothing is stored.
 * The signing key is made from the encryption key and the password, so changing either ends them all.
 */
@Injectable()
export class AdminSessions {
  private readonly password: Buffer;
  private readonly key: Buffer;
  /** When each address last sent a wrong password; the one that sent one longest ago first. */
  private readonly failures = new Map<string, number[]>();

  constructor(
    config: Config,
    private readonly clock: Clock,
  ) {
    this.password = digest(config.adminPassword);
    this.key = Buffer.from(hkdfSync('sha256', Buffer.from(config.encryption.key, 'base64'), this.password, 'admin-session', 32));
  }

  /** The cookie of a new session, or why there is none. An address that keeps guessing has to wait. */
  logIn(password: string, address: string, https: boolean): { cookie: string } | 'wrong password' | 'too many tries' {
    const now = this.clock.now().getTime();
    const failures = (this.failures.get(address) ?? []).filter((at) => now - at < FAILURES_FORGOTTEN_MS);
    if (failures.length === 0) this.failures.delete(address);
    if (failures.length >= MAX_FAILURES) return 'too many tries';
    // Compares digests, so the time taken says nothing about the password or its length.
    if (!timingSafeEqual(digest(password), this.password)) {
      this.failures.delete(address); // so that it goes last
      this.failures.set(address, [...failures, now]);
      if (this.failures.size > MAX_ADDRESSES) this.failures.delete(this.failures.keys().next().value!);
      return 'wrong password';
    }
    const ends = String(now + LASTS_MS);
    return { cookie: cookie(`${ends}.${this.sign(ends)}`, LASTS_MS / 1000, https) };
  }

  /** The cookie that ends a session in this browser. */
  logOut(https: boolean): string {
    return cookie('', 0, https);
  }

  isOpen(cookieHeader: string | undefined): boolean {
    const value = cookieHeader
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${COOKIE}=`))
      ?.slice(COOKIE.length + 1);
    const [ends, signature] = value?.split('.') ?? [];
    if (!ends || !signature) return false;
    return timingSafeEqual(digest(signature), digest(this.sign(ends))) && Number(ends) > this.clock.now().getTime();
  }

  /** Text that comes back to us through a browser, signed so that nobody can change it. */
  seal(text: string): string {
    return `${text}.${this.sign(`sealed:${text}`)}`;
  }

  /** The text, if it is one we sealed; otherwise null. */
  unseal(sealed: string): string | null {
    const cut = sealed.lastIndexOf('.');
    const text = sealed.slice(0, cut);
    const signature = sealed.slice(cut + 1);
    return cut > 0 && timingSafeEqual(digest(signature), digest(this.sign(`sealed:${text}`))) ? text : null;
  }

  private sign(text: string): string {
    return createHmac('sha256', this.key).update(text).digest('base64url');
  }
}

/** Not for scripts to read, and not sent with a request that another site made. */
function cookie(value: string, seconds: number, https: boolean): string {
  return `${COOKIE}=${value}; Max-Age=${seconds}; Path=/admin; HttpOnly; SameSite=Strict${https ? '; Secure' : ''}`;
}

const digest = (text: string) => createHash('sha256').update(text).digest();
