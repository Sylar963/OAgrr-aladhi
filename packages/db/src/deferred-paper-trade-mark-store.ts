import { z } from 'zod';
import {
  appendJsonLines,
  type DeferredLog,
  describeError,
  FlushSchedule,
  readJsonLines,
  rewriteJsonLines,
} from './deferred-persistence.js';
import type {
  PaperTradeMarkStore,
  PersistedPaperTradeMark,
} from './paper-trade-mark-store.js';

const DEFAULT_CACHE_PATH = '.cache/paper-trade-marks.ndjson';
const DEFAULT_MAX_PENDING_ROWS = 50_000;

const nullableNumber = z.number().nullable();

const MarkRowSchema = z.object({
  tradeId: z.string(),
  ts: z.string().transform((value) => new Date(value)),
  underlying: z.string(),
  underlyingPriceUsd: nullableNumber,
  legs: z.array(
    z.object({
      expiry: z.string(),
      strike: z.number(),
      optionRight: z.enum(['call', 'put']),
      netQuantity: z.number(),
      venue: z.string(),
      markUsd: nullableNumber,
      bidUsd: nullableNumber,
      askUsd: nullableNumber,
      closeFeeUsd: nullableNumber,
    }),
  ),
});

function decode(value: unknown): PersistedPaperTradeMark {
  return MarkRowSchema.parse(value);
}

function encode(row: PersistedPaperTradeMark): unknown {
  return { ...row, ts: row.ts.toISOString() };
}

export interface DeferredPaperTradeMarkOptions {
  flushIntervalMs: number;
  cachePath?: string;
  maxPendingRows?: number;
}

/**
 * Journals marks to a local file and flushes them to Postgres on a long interval, so
 * 10-minute sampling never keeps the serverless database awake. Reads merge the
 * unflushed journal with stored rows.
 */
export class DeferredPaperTradeMarkStore implements PaperTradeMarkStore {
  readonly enabled: boolean;
  private readonly cachePath: string;
  private readonly maxPendingRows: number;
  private pending: PersistedPaperTradeMark[];
  private flushPromise: Promise<void> | null = null;
  private warned = false;
  private readonly timer: FlushSchedule | null;

  constructor(
    private readonly delegate: PaperTradeMarkStore,
    options: DeferredPaperTradeMarkOptions,
    private readonly log: DeferredLog,
  ) {
    this.enabled = delegate.enabled;
    this.cachePath = options.cachePath ?? DEFAULT_CACHE_PATH;
    this.maxPendingRows = options.maxPendingRows ?? DEFAULT_MAX_PENDING_ROWS;
    this.pending = readJsonLines(this.cachePath, decode, log);
    this.timer =
      options.flushIntervalMs > 0
        ? new FlushSchedule(
            this.cachePath,
            options.flushIntervalMs,
            () => this.flush(),
            (err: unknown) => {
              this.log.warn(
                { err: describeError(err), pending: this.pending.length },
                'deferred paper trade mark flush failed',
              );
            },
          )
        : null;
    this.warnIfOverThreshold();
  }

  async writeMany(rows: PersistedPaperTradeMark[]): Promise<void> {
    if (rows.length === 0) return;
    appendJsonLines(this.cachePath, rows, encode);
    this.pending.push(...rows);
    this.warnIfOverThreshold();
  }

  async loadForTrade(tradeId: string): Promise<PersistedPaperTradeMark[]> {
    let persisted: PersistedPaperTradeMark[] = [];
    try {
      persisted = await this.delegate.loadForTrade(tradeId);
    } catch (err: unknown) {
      this.log.warn({ err: describeError(err), tradeId }, 'paper trade mark load failed');
    }
    const byTs = new Map<number, PersistedPaperTradeMark>();
    for (const row of [...persisted, ...this.pending]) {
      if (row.tradeId === tradeId) byTs.set(row.ts.getTime(), row);
    }
    return [...byTs.values()].sort((a, b) => a.ts.getTime() - b.ts.getTime());
  }

  async flush(): Promise<void> {
    if (this.flushPromise != null) return this.flushPromise;
    if (this.pending.length === 0) return;
    const batchSize = this.pending.length;
    const flushPromise = this.flushBatch(this.pending.slice(0, batchSize), batchSize);
    this.flushPromise = flushPromise;
    try {
      await flushPromise;
    } finally {
      if (this.flushPromise === flushPromise) this.flushPromise = null;
    }
  }

  async dispose(): Promise<void> {
    this.timer?.dispose();
    try {
      if (this.flushPromise != null) await this.flushPromise;
    } finally {
      await this.delegate.dispose();
    }
  }

  private async flushBatch(batch: PersistedPaperTradeMark[], batchSize: number): Promise<void> {
    await this.delegate.writeMany(batch);
    this.pending = this.pending.slice(batchSize);
    rewriteJsonLines(this.cachePath, this.pending, encode);
    if (this.pending.length <= this.maxPendingRows) this.warned = false;
  }

  private warnIfOverThreshold(): void {
    if (this.warned || this.pending.length <= this.maxPendingRows) return;
    this.warned = true;
    this.log.warn(
      { pending: this.pending.length, threshold: this.maxPendingRows },
      'paper trade mark cache exceeds warning threshold',
    );
  }
}
