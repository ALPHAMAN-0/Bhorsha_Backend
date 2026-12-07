import { Logger } from '@nestjs/common';

/**
 * A background job that runs every few seconds inside the API process: the sweeps that expire
 * offers, payments, keys and reports. A run never overlaps the previous one (a slow database
 * makes the job skip a beat instead of piling up runs), an error is logged and never escapes,
 * and the timer never keeps the process alive on its own.
 *
 * Every job keeps its state in the database, so a restart loses nothing: the next run picks up
 * where the last one stopped.
 */
export class IntervalJob {
  private readonly logger: Logger;
  private timer?: NodeJS.Timeout;
  private first?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly name: string,
    private readonly everyMs: number,
    private readonly work: () => Promise<unknown>,
  ) {
    this.logger = new Logger(name);
  }

  /** Starts the timer. The first run waits firstAfterMs (by default one interval). */
  start(firstAfterMs = this.everyMs): void {
    this.stop();
    this.first = setTimeout(() => {
      void this.runOnce();
      this.timer = setInterval(() => void this.runOnce(), this.everyMs);
      this.timer.unref();
    }, firstAfterMs);
    this.first.unref();
  }

  stop(): void {
    clearTimeout(this.first);
    clearInterval(this.timer);
    this.first = undefined;
    this.timer = undefined;
  }

  /** Runs the job now, unless a run is still going. Returns false when it skipped. Never throws. */
  async runOnce(): Promise<boolean> {
    if (this.running) {
      return false;
    }
    this.running = true;
    try {
      await this.work();
    } catch (error) {
      this.logger.error(`${this.name} failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
    return true;
  }
}
