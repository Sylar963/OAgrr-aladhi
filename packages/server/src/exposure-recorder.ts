import {
  type SpotCandle,
  type TradeEvent,
  exposureFlow,
  captureExposure,
  feedLogger,
  getAdapter,
} from '@oggregator/core';
import { ExposureArchive } from '@oggregator/db';
import { bookLookup } from './dealer-book-lookup.js';

const interval = 300000;
export const exposureArchive = new ExposureArchive(
  process.env['BTC_EXPOSURE_DIR'] ?? '.cache/btc-exposure',
);
export class ExposureRecorder {
  readonly archive = exposureArchive;
  constructor(
    private readonly candles: () => Promise<SpotCandle[]>,
    private readonly trades: () => TradeEvent[],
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
    const adapter = getAdapter('deribit');
    const expiries = await adapter.listExpiries('BTC');
    const expiry = [...expiries].sort().find((e) => Date.parse(e + 'T08:00:00Z') > Date.now());
    if (!expiry) throw new Error('No active BTC expiry');
    const [chain, bars] = await Promise.all([
      adapter.fetchOptionChain({ underlying: 'BTC', expiry }),
      this.candles().catch((err: unknown) => {
        this.log.warn({ err: String(err) }, 'BTC replay candles unavailable');
        return [];
      }),
    ]);
    const now = Date.now();
    const { frame, audit } = captureExposure(chain, bookLookup, now);
    await this.archive.record({
      ...frame,
      flow: exposureFlow(frame, this.trades()),
      candles: bars.filter((c) => c.timestamp + 60000 <= now).slice(-60),
    });
    this.log.info(audit, 'BTC exposure coverage');
  }
}
