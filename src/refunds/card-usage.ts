import { Injectable } from '@nestjs/common';
import { recordCardStatus } from '../fulfilment/record-card-status.js';
import { ProviderGateway } from '../provider/provider-gateway.js';
import { esimUsage, type Usage } from '../provider/usage.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';

/** Finds out whether a card has been used. */
@Injectable()
export class CardUsage {
  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly provider: ProviderGateway,
  ) {}

  /**
   * Asks the provider, records what it says, and answers from what is recorded then: a notice
   * that came while it was asked, and so is newer than its answer, counts instead. A card that never reached its buyer is unused; one the
   * provider does not know is unclear, for a person to decide, unless it told us of a use before:
   * that stands. Throws when the provider cannot be asked.
   */
  async check(cardId: string): Promise<Usage> {
    const card = await this.database.esimUnit.findUniqueOrThrow({
      where: { id: cardId },
      include: { attempts: { where: { activeUnitId: cardId } } },
    });
    if (!card.iccid || !card.deliveryStartedAt) return 'unused';
    const [attempt] = card.attempts;
    if (!attempt) return recordedUsage(card);
    // As of when we asked: a notice of something newer, arriving meanwhile, stands.
    const at = this.clock.now();
    const found = await this.provider.findOrder(attempt.channelOrderNo);
    if (!found) return recordedUsage(card);
    const said = { iccid: card.iccid, providerOrderNos: [], at };
    if (found.orderStatus) {
      await recordCardStatus(this.database, 'order-status-changed', [{ ...said, value: found.orderStatus }]);
    }
    if (found.profileState) {
      await recordCardStatus(this.database, 'profile-changed', [{ ...said, value: found.profileState }]);
    }
    const stored = await this.database.esimUnit.findUniqueOrThrow({ where: { id: cardId } });
    return esimUsage(stored.providerOrderStatus, stored.profileState);
  }

  /** Whether a card was used, from what the provider told us before: when it cannot be asked now. */
  async recorded(cardId: string): Promise<Usage> {
    return recordedUsage(await this.database.esimUnit.findUniqueOrThrow({ where: { id: cardId } }));
  }
}

/** A use the provider told us of stands; nothing else it told us before is certain now. */
function recordedUsage(card: { providerOrderStatus: string | null; profileState: string | null }): Usage {
  return esimUsage(card.providerOrderStatus, card.profileState) === 'used' ? 'used' : 'unclear';
}
