import type { Logger } from '@nestjs/common';
import type { EventSource, InboundEvent } from '../generated/prisma/client.js';
import type { Clock } from './clock.js';
import type { Database } from './database.js';
import { errorLine } from './error-line.js';

const MINUTE = 60_000;
const GIVE_UP_AFTER = 20;
const LATER_MS = 10 * MINUTE;

/**
 * Acts on the stored events from these sources that are due. One that fails is tried again later,
 * a minute more each time, and given up after 20 tries with its error kept for an admin. One whose
 * handler answers 'later' cannot be acted on yet: it waits 10 minutes, without counting a try.
 * What an admin did to an event meanwhile stands: one ignored stays done, and one retried keeps
 * its fresh start.
 */
export async function processDueEvents(
  database: Database,
  clock: Clock,
  logger: Logger,
  sources: EventSource[],
  handle: (event: InboundEvent) => Promise<void | 'later'>,
): Promise<void> {
  const due = await database.inboundEvent.findMany({
    where: { source: { in: sources }, processedAt: null, nextRunAt: { lte: clock.now() } },
    // Ids are made in order too, for those received in the same millisecond.
    orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
    take: 100,
  });
  for (const event of due) {
    // As it was read: an admin who ignored or retried it meanwhile decided instead.
    const untouched = { id: event.id, processedAt: null, tries: event.tries, nextRunAt: event.nextRunAt };
    try {
      if ((await handle(event)) === 'later') {
        await database.inboundEvent.updateMany({
          where: untouched,
          data: { nextRunAt: new Date(clock.now().getTime() + LATER_MS) },
        });
        continue;
      }
      // Handled: done, even when an admin retried it meanwhile; but not over an admin's ignoring it.
      await database.inboundEvent.updateMany({
        where: { id: event.id, processedAt: null },
        data: { processedAt: clock.now(), nextRunAt: null, error: null, tries: { increment: 1 } },
      });
    } catch (error) {
      // Only the error's name: what failed may carry a token or a buyer's details. Its first line
      // is kept with the event, for an admin.
      logger.error(`Event ${event.id} failed (${error instanceof Error ? error.name : 'unknown'})`);
      const tries = event.tries + 1;
      await database.inboundEvent.updateMany({
        where: untouched,
        data: {
          tries,
          nextRunAt: tries >= GIVE_UP_AFTER ? null : new Date(clock.now().getTime() + tries * MINUTE),
          error: errorLine(error),
        },
      });
    }
  }
}
