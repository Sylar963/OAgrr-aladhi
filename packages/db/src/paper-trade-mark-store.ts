import type { Pool } from 'pg';
import { createPgPool } from './pg-pool.js';

const INSERT_BATCH_SIZE = 200;
const FIELD_COUNT = 5;

export interface PaperTradeMarkLeg {
  expiry: string;
  strike: number;
  optionRight: 'call' | 'put';
  netQuantity: number;
  venue: string;
  markUsd: number | null;
  bidUsd: number | null;
  askUsd: number | null;
  /** Taker fee per base unit to close at the touch on that side, when the venue publishes it. */
  closeFeeUsd: number | null;
}

export interface PersistedPaperTradeMark {
  tradeId: string;
  ts: Date;
  underlying: string;
  underlyingPriceUsd: number | null;
  legs: PaperTradeMarkLeg[];
}

export interface PaperTradeMarkStore {
  readonly enabled: boolean;
  writeMany(rows: PersistedPaperTradeMark[]): Promise<void>;
  loadForTrade(tradeId: string): Promise<PersistedPaperTradeMark[]>;
  dispose(): Promise<void>;
}

export class NoopPaperTradeMarkStore implements PaperTradeMarkStore {
  readonly enabled = false;
  async writeMany(_rows: PersistedPaperTradeMark[]): Promise<void> {}
  async loadForTrade(_tradeId: string): Promise<PersistedPaperTradeMark[]> {
    return [];
  }
  async dispose(): Promise<void> {}
}

export class PostgresPaperTradeMarkStore implements PaperTradeMarkStore {
  readonly enabled = true;
  private pool: Pool | null = null;

  constructor(private readonly poolFactory: () => Pool) {}

  static fromConnectionString(connectionString: string): PostgresPaperTradeMarkStore {
    return new PostgresPaperTradeMarkStore(() =>
      createPgPool({
        connectionString,
        max: 1,
        connectionTimeoutMillis: 5_000,
        statement_timeout: 10_000,
        query_timeout: 10_000,
        idleTimeoutMillis: 10_000,
      }),
    );
  }

  async writeMany(rows: PersistedPaperTradeMark[]): Promise<void> {
    for (let index = 0; index < rows.length; index += INSERT_BATCH_SIZE) {
      const batch = rows.slice(index, index + INSERT_BATCH_SIZE);
      const values: unknown[] = [];
      const placeholders = batch.map((row, batchIndex) => {
        const offset = batchIndex * FIELD_COUNT;
        values.push(row.tradeId, row.ts, row.underlying, row.underlyingPriceUsd, JSON.stringify(row.legs));
        return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}::jsonb)`;
      });
      await this.getPool().query(
        `INSERT INTO paper_trade_marks (trade_id, ts, underlying, underlying_price_usd, legs)
         VALUES ${placeholders.join(', ')}
         ON CONFLICT (trade_id, ts) DO NOTHING`,
        values,
      );
    }
  }

  async loadForTrade(tradeId: string): Promise<PersistedPaperTradeMark[]> {
    const res = await this.getPool().query<{
      trade_id: string;
      ts: Date;
      underlying: string;
      underlying_price_usd: number | null;
      legs: PaperTradeMarkLeg[];
    }>(
      `SELECT trade_id, ts, underlying, underlying_price_usd, legs
       FROM paper_trade_marks WHERE trade_id = $1 ORDER BY ts`,
      [tradeId],
    );
    return res.rows.map((row) => ({
      tradeId: row.trade_id,
      ts: row.ts,
      underlying: row.underlying,
      underlyingPriceUsd: row.underlying_price_usd,
      legs: row.legs,
    }));
  }

  async dispose(): Promise<void> {
    await this.pool?.end();
    this.pool = null;
  }

  private getPool(): Pool {
    this.pool ??= this.poolFactory();
    return this.pool;
  }
}
