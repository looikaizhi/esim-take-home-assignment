import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundLoop } from '../src/shared/background-loop.js';

const hour = 60 * 60 * 1000;

describe('background loop', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps running its jobs once started, until the application stops', async () => {
    const loop = new BackgroundLoop();
    const job = { name: 'job', runOnce: vi.fn(async () => {}) };
    loop.add(job);
    loop.start();

    await vi.advanceTimersByTimeAsync(hour);
    expect(job.runOnce.mock.calls.length).toBeGreaterThan(10);

    await loop.beforeApplicationShutdown();
    job.runOnce.mockClear();
    await vi.advanceTimersByTimeAsync(hour);
    expect(job.runOnce).not.toHaveBeenCalled();
  });

  it('carries on after a job fails, and logs which one', async () => {
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const loop = new BackgroundLoop();
    const next = { name: 'next', runOnce: vi.fn(async () => {}) };
    loop.add({ name: 'broken', runOnce: () => Promise.reject(new Error('no luck')) });
    loop.add(next);
    loop.start();

    await vi.advanceTimersByTimeAsync(hour);
    expect(next.runOnce.mock.calls.length).toBeGreaterThan(10);
    expect(log.mock.calls[0]![0]).toContain('broken');
    await loop.beforeApplicationShutdown();
  });

  it('never overlaps two passes, and lets the running one finish before stopping', async () => {
    const loop = new BackgroundLoop();
    let running = 0;
    let most = 0;
    loop.add({
      name: 'slow',
      runOnce: async () => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 60_000));
        running--;
      },
    });
    loop.start();
    await vi.advanceTimersByTimeAsync(hour);
    expect(most).toBe(1);

    await vi.waitUntil(() => running === 1);
    const stopping = loop.beforeApplicationShutdown();
    await vi.advanceTimersByTimeAsync(60_000);
    await stopping;
    expect(running).toBe(0);
  });
});
