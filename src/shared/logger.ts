import { ConsoleLogger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';

/** Logs carry ids only. Pass it errors whole, not their message or stack, so that it can clean them. */
export class AppLogger extends ConsoleLogger {
  override error(message: unknown, ...rest: unknown[]): void {
    super.error(withoutValues(message), ...rest.map(withoutValues));
  }
}

/** The message of this error holds every value that was being saved, such as a QR code. */
function withoutValues(value: unknown): unknown {
  if (!(value instanceof Prisma.PrismaClientValidationError)) return value;
  const stackFrames = value.stack?.match(/^ +at .*$/gm) ?? [];
  return [value.name, ...stackFrames].join('\n');
}
