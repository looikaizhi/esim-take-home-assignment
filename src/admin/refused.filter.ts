import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { InvalidRange } from '../finance/reports.js';
import { PurchaseRefused } from '../fulfilment/purchase-admin.js';
import { ResendRefused } from '../fulfilment/resend.js';
import { Prisma } from '../generated/prisma/client.js';
import { PriceRefused } from '../pricing/pricing-admin.js';
import { RefundRefused } from '../refunds/refund-refused.js';

/** Tells the admin why something was refused (409), makes no sense (400), or does not exist (404). */
@Catch(PurchaseRefused, RefundRefused, PriceRefused, ResendRefused, InvalidRange, Prisma.PrismaClientKnownRequestError)
export class RefusedFilter extends BaseExceptionFilter implements ExceptionFilter {
  override catch(error: Error, host: ArgumentsHost): void {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError)) {
      super.catch(new HttpException(error.message, error instanceof InvalidRange ? 400 : 409), host);
    } else if (error.code === 'P2025') {
      super.catch(new HttpException('Not found', 404), host);
    } else {
      super.catch(error, host);
    }
  }
}
