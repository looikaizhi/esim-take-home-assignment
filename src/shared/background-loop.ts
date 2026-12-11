import { Injectable, Logger, type BeforeApplicationShutdown } from '@nestjs/common';

export interface BackgroundJob {
  name: string;
  /** Does the work that is due now. Tests call this themselves. */
  runOnce(): Promise<void>;
}

const PAUSE_MS = 5_000;

/** Pauses, runs every job, and starts again. The database is the job queue. */
@Injectable()
export class BackgroundLoop implements BeforeApplicationShutdown {
  private readonly logger = new Logger(BackgroundLoop.name);
  private readonly jobs: BackgroundJob[] = [];
  private stopping = false;
  private timer?: NodeJS.Timeout;
  private pass = Promise.resolve();

  add(job: BackgroundJob): void {
    this.jobs.push(job);
  }

  /** Called by main.ts only, so that the loop is off in tests. */
  start(): void {
    this.timer = setTimeout(() => {
      this.pass = this.runJobs().finally(() => {
        if (!this.stopping) this.start();
      });
    }, PAUSE_MS);
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.pass;
  }

  private async runJobs(): Promise<void> {
    for (const job of this.jobs) {
      try {
        await job.runOnce();
      } catch (error) {
        this.logger.error(`Job ${job.name} failed`, error);
      }
    }
  }
}
