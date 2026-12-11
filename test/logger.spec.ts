import { Logger } from '@nestjs/common';
import { expect, it, onTestFinished, vi } from 'vitest';
import { AppLogger } from '../src/shared/logger.js';
import { useTestDatabase } from './support/database.js';

const db = useTestDatabase();

function written(log: () => void): string {
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  Logger.overrideLogger(new AppLogger());
  onTestFinished(() => {
    Logger.overrideLogger(undefined as never);
    vi.restoreAllMocks();
  });
  log();
  return write.mock.calls.map(([text]) => String(text)).join('');
}

it('never logs the values of a failed query', async () => {
  const error = await db.esimUnit
    .updateMany({ data: { lpa: 'LPA:1$example$SECRET', status: 'NO_SUCH_STATUS' as never } })
    .catch((reason: unknown) => reason);

  const logger = new Logger('test');
  const text = written(() => {
    logger.error(error); // as Nest does for a failed request
    logger.error('Job x failed', error); // as we do
  });

  expect(text).not.toContain('SECRET');
  expect(text).toContain('Job x failed');
  expect(text).toContain('PrismaClientValidationError');
  expect(text).toContain('logger.spec.ts'); // where it happened
});

it('logs any other error in full', () => {
  const logger = new Logger('test');
  expect(written(() => logger.error('Job x failed', new Error('no luck')))).toContain('no luck');
});
