import { BadRequestException, Controller, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import { Clock } from '../shared/clock.js';
import { Config } from '../shared/config.js';
import { Database } from '../shared/database.js';
import { parseProviderEvent } from './provider-events.js';
import { providerEventKey, verifyProviderSignature } from './signature.js';

@Controller('webhooks/provider')
export class ProviderWebhookController {
  constructor(
    private readonly database: Database,
    private readonly config: Config,
    private readonly clock: Clock,
  ) {}

  /** Checks, stores, then answers. A background job acts on the event. */
  @Post()
  @HttpCode(200)
  async receive(@Req() request: { rawBody?: Buffer }) {
    const raw = request.rawBody?.toString('utf8') ?? '';
    if (!verifyProviderSignature(raw, this.config.provider.secret)) throw new UnauthorizedException();
    const body = JSON.parse(raw) as Record<string, unknown>; // an object: the signature checked that
    try {
      parseProviderEvent(body);
    } catch {
      throw new BadRequestException('Unknown event');
    }

    // If this fails, the provider gets no success answer and sends the event again.
    const now = this.clock.now();
    await this.database.inboundEvent.createMany({
      data: [
        {
          source: 'PROVIDER',
          dedupKey: providerEventKey(body),
          payload: body as object,
          receivedAt: now,
          nextRunAt: now,
        },
      ],
      skipDuplicates: true, // the same signed event again: stored already
    });
    return { code: '0000', msg: 'success' };
  }
}
