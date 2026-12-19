import { ExposureTelemetry } from './exposure-telemetry.js';
import { auditExposure, type SpotCandle, feedLogger } from '@oggregator/core';
import { ExposureArchive } from '@oggregator/db';
import type { ExposureSource } from './exposure-source.js';
const interval = 300000;
export const exposureArchive = new ExposureArchive(
  process.env['BTC_EXPOSURE_DIR'] ?? '.cache/btc-exposure',
);
export class ExposureRecorder {
  readonly archive = exposureArchive;
  private readonly telemetry = new ExposureTelemetry();
  constructor(
    private readonly candles: () => Promise<SpotCandle[]>,
    private readonly source: ExposureSource,
  ) {}
  private timer?: ReturnType<typeof setInterval>;
  private pending: Promise<void> | null = null;
  private readonly log = feedLogger('btc-exposure');
  start() {
    if (this.timer) return;
    const sample = () => {
      this.pending ??= this.record()
        .catch((err: unknown) =>
          this.log.warn({ err: String(err) }, 'BTC exposure recording failed'),
        )
        .finally(() => {
          this.pending = null;
        });
    };
    sample();
    this.timer = setInterval(sample, interval);
    this.timer.unref();
  }
  async dispose() {
    clearInterval(this.timer);
    delete this.timer;
    await this.pending;
  }
  private async record() {
    const expiry = (await this.source.dates('all')).expiries[0];
    if (!expiry) throw new Error('No active BTC expiry');
    const bars = await this.candles().catch((err: unknown) => {
      this.log.warn({ err: String(err) }, 'BTC replay candles unavailable');
      return [];
    });
    const frame = await this.source.snapshot('all', expiry);
    const now = frame.observedAt;
    const audit = auditExposure(frame);
    await this.archive.record({
      ...frame,
      candles: bars.filter((c) => c.timestamp + 60000 <= now).slice(-60),
    });
    this.log.info(audit, 'BTC exposure coverage');
    try {
      const metrics = this.telemetry.observe(frame);
      if (metrics.issues.length) this.log.warn(metrics, 'BTC exposure diagnostics');
      else this.log.info(metrics, 'BTC exposure diagnostics');
    } catch (err) {
      this.log.warn({ err: String(err) }, 'BTC exposure diagnostics failed');
    }
  }
}
