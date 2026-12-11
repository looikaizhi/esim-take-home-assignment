import type { Logger } from '@nestjs/common';
import type { EventSource, InboundEvent } from '../generated/prisma/client.js';
import type { Clock } from './clock.js';
import type { Database } from './database.js';

const MINUTE = 60_000;
const GIVE_UP_AFTER = 20;

/**
 * Acts on the stored events from these sources that are due. One that fails is tried again later,
 * a minute more each time, and given up after 20 tries with its error kept for an admin.
 */
export async function processDueEvents(
  database: Database,
  clock: Clock,
  logger: Logger,
  sources: EventSource[],
  handle: (event: InboundEvent) => Promise<void>,
): Promise<void> {
  const due = await database.inboundEvent.findMany({
    where: { source: { in: sources }, nextRunAt: { lte: clock.now() } },
    // Ids are made in order too, for those received in the same millisecond.
    orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    take: 100,
  });
  for (const event of due) {
    try {
      await handle(event);
      await database.inboundEvent.update({
        where: { id: event.id },
        data: { processedAt: clock.now(), nextRunAt: null, error: null, tries: { increment: 1 } },
      });
    } catch (error) {
      // Only the error's name: what failed may carry a token or a buyer's details. Its first line
      // is kept with the event, for an admin.
      logger.error(`Event ${event.id} failed (${error instanceof Error ? error.name : 'unknown'})`);
      const tries = event.tries + 1;
      await database.inboundEvent.update({
        where: { id: event.id },
        data: {
          tries,
          nextRunAt: tries >= GIVE_UP_AFTER ? null : new Date(clock.now().getTime() + tries * MINUTE),
          // The first line only: the rest of a database error can hold the values it was saving.
          error: error instanceof Error ? (error.message.trim().split('\n')[0] ?? error.name) : 'Unknown error',
        },
      });
    }
  }
}
