import { Catch, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from '../generated/prisma/client.js';

/**
 * The database had no connection free to start a transaction in time. P2028 also says a
 * transaction ran out of time midway, which sending it again would not change: that one is not.
 */
export const isBusy = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028' && error.message.includes('Unable to start a transaction');

/** Answers 503, to be tried again in a second: every request that changes something can be sent twice. */
export function answerBusy(host: ArgumentsHost): void {
  const response = host.switchToHttp().getResponse<{ setHeader(name: string, value: string): void; status(code: number): { json(body: unknown): void } }>();
  response.setHeader('Retry-After', '1');
  response.status(503).json({ statusCode: 503, message: 'Busy: send it again shortly' });
}

/** A burst of requests larger than the database's connections is answered 503, not 500. */
@Catch(Prisma.PrismaClientKnownRequestError)
export class BusyFilter extends BaseExceptionFilter implements ExceptionFilter {
  override catch(error: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost): void {
    if (isBusy(error)) answerBusy(host);
    else super.catch(error, host);
  }
}
