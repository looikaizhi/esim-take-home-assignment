import { createHash, timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Config } from '../../shared/config.js';

/** Lets through only our website's server, which sends the shared key in x-api-key. */
@Injectable()
export class WebsiteKeyGuard implements CanActivate {
  private readonly expected: Buffer;

  constructor(config: Config) {
    this.expected = digest(config.websiteApiKey);
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ headers: Record<string, unknown> }>();
    const given = request.headers['x-api-key'];
    // Compares digests, so the time taken says nothing about the key or its length.
    if (typeof given !== 'string' || !timingSafeEqual(digest(given), this.expected)) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

function digest(text: string): Buffer {
  return createHash('sha256').update(text).digest();
}
