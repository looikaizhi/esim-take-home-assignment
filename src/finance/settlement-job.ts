import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Marketplaces } from '../channels/marketplace.js';
import { flagForReview } from '../orders/flag-for-review.js';
import { lockOrder } from '../orders/lock-order.js';
import { BackgroundLoop, type BackgroundJob } from '../shared/background-loop.js';
import { Clock } from '../shared/clock.js';
import { Database } from '../shared/database.js';
import { Decimal } from '../shared/money.js';
import type { Prisma } from '../generated/prisma/client.js';
import { keptData, keptFromBuyer } from '../refunds/paid-per-card.js';
import type { ChannelSettlement } from './channel-settlement.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** How long a platform can take to correct its money after a refund. */
const CORRECTED_WITHIN = 30 * DAY;
/** Orders read in one run, so that other jobs get their turn. */
const BATCH = 20;

/**
 * Once a day, reads the platform's money for every paid Shopee and Lazada order that is not
 * settled, or whose refund was approved, or its total changed, in the last 30 days: a platform
 * corrects its figures after a refund. And once more after those 30 days, for a correction made
 * after the last reading within them; until that reading succeeds, for up to 30 days more.
 */
@Injectable()
export class SettlementJob implements BackgroundJob, OnModuleInit {
  readonly name = 'settlements';
  private readonly logger = new Logger(SettlementJob.name);
  private toRead: string[] = [];
  private nextListAt = 0;
  private nextRunAt = 0;

  constructor(
    private readonly database: Database,
    private readonly clock: Clock,
    private readonly marketplaces: Marketplaces,
    private readonly loop: BackgroundLoop,
  ) {}

  onModuleInit(): void {
    this.loop.add(this);
  }

  async runOnce(): Promise<void> {
    const now = this.clock.now().getTime();
    if (now < this.nextRunAt) return;
    if (now >= this.nextListAt) {
      this.toRead = await this.due();
      this.nextListAt = now + DAY;
    }
    for (let count = 0; count < BATCH; count++) {
      const orderId = this.toRead.shift();
      if (!orderId) return;
      try {
        await this.readOrder(orderId);
      } catch (error) {
        // Read again tomorrow. The others wait a minute: every job waits for this one, and a
        // platform that is down would take as long again for each of them.
        this.logger.error(`Reading the settlement of order ${orderId} failed (${error instanceof Error ? error.name : 'unknown'})`);
        this.nextRunAt = now + MINUTE;
        return;
      }
    }
  }

  private async due(): Promise<string[]> {
    const now = this.clock.now().getTime();
    const orders = await this.database.order.findMany({
      where: {
        paidAt: { not: null },
        shop: { channel: { in: ['SHOPEE', 'LAZADA'] } },
        OR: [{ settledAt: null }, { refundCases: { some: this.changedWithin(2 * CORRECTED_WITHIN) } }],
      },
      orderBy: [{ placedAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        settledAt: true,
        settlementReadAt: true,
        refundCases: { where: { status: 'APPROVED' }, select: { decidedAt: true, totalChangedAt: true } },
      },
    });
    return orders
      .filter((order) => {
        if (!order.settledAt) return true;
        const changed = Math.max(...order.refundCases.map((r) => Math.max(r.decidedAt?.getTime() ?? 0, r.totalChangedAt?.getTime() ?? 0)));
        const doubtEnds = changed + CORRECTED_WITHIN;
        // Within the 30 days; or after them, until it has been read since they ended.
        return now < doubtEnds || (order.settlementReadAt?.getTime() ?? 0) < doubtEnds;
      })
      .map((order) => order.id);
  }

  async readOrder(orderId: string): Promise<void> {
    const order = await this.database.order.findUniqueOrThrow({ where: { id: orderId }, include: { shop: true } });
    const marketplace = this.marketplaces.adapterFor(order.shop.channel);
    if (!(await marketplace.isConnected(order.shop))) return; // read again once its seller authorizes us
    const settlement = await marketplace.fetchSettlement(order.shop, order.externalOrderId);
    if (settlement) await this.save(orderId, settlement);
  }

  /** Refunds whose effect a platform may not have reported yet: approved, or their total changed, lately. */
  private lately() {
    return this.changedWithin(CORRECTED_WITHIN);
  }

  /** Refunds approved, or whose total changed, within this long. */
  private changedWithin(ms: number) {
    const since = new Date(this.clock.now().getTime() - ms);
    return { status: 'APPROVED', OR: [{ decidedAt: { gt: since } }, { totalChangedAt: { gt: since } }] } satisfies Prisma.RefundCaseWhereInput;
  }

  /**
   * A corrected amount updates its own row, and one the platform no longer reports becomes 0.
   * For 30 days after a refund, figures that may not count it yet are not taken for final.
   */
  private async save(orderId: string, { entries, complete }: ChannelSettlement): Promise<void> {
    await this.database.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const prefix = `settlement:${orderId}:`;
      const saved = async () => {
        // By order first: its index finds the rows, which LIKE on ref could not.
        const rows = await tx.financeEntry.findMany({ where: { orderId, ref: { startsWith: prefix } }, orderBy: { ref: 'asc' } });
        return rows.map((row) => `${row.ref} ${row.amountMyr.toFixed(2)}`).join();
      };
      const before = await saved();
      await tx.financeEntry.updateMany({
        where: { orderId, ref: { startsWith: prefix, notIn: entries.map(({ id }) => prefix + id) } },
        data: { amount: 0, amountMyr: 0 },
      });
      for (const { id, label, amountMyr, at } of entries) {
        const ref = prefix + id;
        const money = { label, amount: amountMyr, amountMyr, occurredAt: at };
        await tx.financeEntry.upsert({
          where: { ref },
          create: { ref, orderId, source: 'CHANNEL', currency: 'MYR', ...money },
          update: money,
        });
      }
      const { settledAt } = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
      // Figures no different from the last ones read are doubted only until they settle the order.
      const unchanged = !settledAt && before !== '' && before === (await saved());
      const settles = complete && !(await this.refundNotCountedYet(tx, orderId, entries, unchanged));
      if (complete && !settles && settledAt) {
        await flagForReview(tx, orderId, 'After a refund, the platform now reports more money than the buyer kept: the profit is estimated for 30 days after the refund or its last change');
      }
      await tx.order.update({
        where: { id: orderId },
        data: { settledAt: settles ? (settledAt ?? this.clock.now()) : null, settlementReadAt: this.clock.now() },
      });
    });
  }

  /**
   * After a refund approved, or its total changed, lately, figures unchanged since the last reading, or that come to more
   * than the buyer kept, may be from before the platform counted it. The order is not settled on
   * them, and one settled already is estimated again.
   */
  private async refundNotCountedYet(
    tx: Prisma.TransactionClient,
    orderId: string,
    entries: ChannelSettlement['entries'],
    unchanged: boolean,
  ): Promise<boolean> {
    if ((await tx.refundCase.count({ where: { orderId, ...this.lately() } })) === 0) return false;
    if (unchanged) return true;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: keptData });
    const net = entries.reduce((sum, { amountMyr }) => sum.plus(amountMyr), new Decimal(0));
    return net.gt(keptFromBuyer(order));
  }
}
