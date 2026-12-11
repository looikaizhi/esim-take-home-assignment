import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/** Reads what a client sent, or answers 400 saying what is wrong with it. */
export function parseBody<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new BadRequestException(z.prettifyError(parsed.error));
  return parsed.data;
}
