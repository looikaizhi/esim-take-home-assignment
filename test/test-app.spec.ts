import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { BackgroundLoop } from '../src/shared/background-loop.js';
import { Clock } from '../src/shared/clock.js';
import { startApp } from './support/app.js';

describe('the application under test', () => {
  it('moves time only when a test moves it', async () => {
    const { app, clock } = await startApp();
    onTestFinished(() => app.close());

    expect(app.get(Clock).now().toISOString()).toBe('2026-01-15T04:00:00.000Z');
    clock.advance(90_000);
    expect(app.get(Clock).now().toISOString()).toBe('2026-01-15T04:01:30.000Z');
  });

  it('leaves the background loop off', async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const { app } = await startApp();
    onTestFinished(() => app.close());
    const runOnce = vi.fn(async () => {});
    app.get(BackgroundLoop).add({ name: 'job', runOnce });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(runOnce).not.toHaveBeenCalled();
  });

  it('refuses a database that is not a test database', async () => {
    await expect(startApp({ databaseUrl: 'postgresql://esim:secret@127.0.0.1:5433/esim' })).rejects.toThrow('_test');
  });
});
