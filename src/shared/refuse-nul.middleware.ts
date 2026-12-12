import { Injectable, type NestMiddleware } from '@nestjs/common';

/**
 * Refuses, with 400, a request whose address or body holds a NUL character: PostgreSQL can keep no
 * text with one, so it could only fail later. The body is walked without recursion, as it may be
 * nested deeper than a call stack goes.
 */
@Injectable()
export class RefuseNul implements NestMiddleware {
  use(request: { originalUrl: string; body?: unknown }, response: { status(code: number): { json(body: unknown): void } }, next: () => void): void {
    if (/%00/i.test(request.originalUrl) || holdsNul(request.body)) {
      response.status(400).json({ statusCode: 400, message: 'A NUL character is not allowed' });
      return;
    }
    next();
  }
}

function holdsNul(body: unknown): boolean {
  const left: unknown[] = [body];
  while (left.length > 0) {
    const value = left.pop();
    if (typeof value === 'string' && value.includes('\0')) return true;
    if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (key.includes('\0')) return true;
        left.push(item);
      }
    }
  }
  return false;
}
