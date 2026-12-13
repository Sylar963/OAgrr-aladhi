import type { Pool } from 'pg';
import { createPgPool } from './pg-pool.js';

export type ExchangePortfolioVenue = 'derive' | 'thalex' | 'paradex';

export interface PersistedExchangePosition {
  legId: string;
  underlying: string;
  expiry: string;
  strike: number;
  optionRight: 'call' | 'put';
  size: number;
  entryPriceUsd: number;
  entryIv: number | null;
  realizedPnlUsd: number;
  entryTs: number;
}

export interface PersistedExchangeTrade {
  underlyingPriceUsd?: number | null;
  tradeId: string;
  orderId: string | null;
  groupId: string | null;
  instrumentName: string;
  underlying: string;
  expiry: string;
  strike: number;
  optionRight: 'call' | 'put';
  direction: 'buy' | 'sell';
  amount: number;
  priceUsd: number;
  feeUsd: number | null;
  realizedPnlUsd: number | null;
  liquidityRole: 'maker' | 'taker' | null;
  timestampMs: number;
}

export interface ExchangeTradeSummary {
  tradeCount: number;
  grossBuyPremiumUsd: number;
  grossSellPremiumUsd: number;
  knownFeesUsd: number | null;
  realizedPnlUsd: number | null;
  fillsWithoutFee: number;
  fillsWithoutRealizedPnl: number;
  historyFromMs: number | null;
  lastTradeAtMs: number | null;
  lastSyncedAtMs: number | null;
}

export interface ExchangePortfolioLedgerStore {
  readonly enabled: boolean;
  loadPositions(
    accountId: string,
    venue: ExchangePortfolioVenue,
  ): Promise<PersistedExchangePosition[]>;
  replacePositions(
    accountId: string,
    venue: ExchangePortfolioVenue,
    positions: PersistedExchangePosition[],
    observedAt: Date,
  ): Promise<void>;
  upsertTrades(
    accountId: string,
    venue: ExchangePortfolioVenue,
    trades: PersistedExchangeTrade[],
    syncedAt: Date,
  ): Promise<void>;
  loadTrades(
    accountId: string,
    venue: ExchangePortfolioVenue,
    limit: number,
    underlying?: string,
  ): Promise<PersistedExchangeTrade[]>;
  loadTradeSummary(
    accountId: string,
    venue: ExchangePortfolioVenue,
    underlying?: string,
  ): Promise<ExchangeTradeSummary>;
  dispose(): Promise<void>;
}

export class NoopExchangePortfolioLedgerStore implements ExchangePortfolioLedgerStore {
  readonly enabled = false;
  async loadPositions(
    _accountId: string,
    _venue: ExchangePortfolioVenue,
  ): Promise<PersistedExchangePosition[]> {
    return [];
  }
  async replacePositions(
    _accountId: string,
    _venue: ExchangePortfolioVenue,
    _positions: PersistedExchangePosition[],
    _observedAt: Date,
  ): Promise<void> {}
  async upsertTrades(
    _accountId: string,
    _venue: ExchangePortfolioVenue,
    _trades: PersistedExchangeTrade[],
    _syncedAt: Date,
  ): Promise<void> {}
  async loadTrades(
    _accountId: string,
    _venue: ExchangePortfolioVenue,
    _limit: number,
    _underlying?: string,
  ): Promise<PersistedExchangeTrade[]> {
    return [];
  }
  async loadTradeSummary(
    _accountId: string,
    _venue: ExchangePortfolioVenue,
    _underlying?: string,
  ): Promise<ExchangeTradeSummary> {
    return {
      tradeCount: 0,
      grossBuyPremiumUsd: 0,
      grossSellPremiumUsd: 0,
      knownFeesUsd: null,
      realizedPnlUsd: null,
      fillsWithoutFee: 0,
      fillsWithoutRealizedPnl: 0,
      historyFromMs: null,
      lastTradeAtMs: null,
      lastSyncedAtMs: null,
    };
  }
  async dispose(): Promise<void> {}
}

interface PositionRow {
  leg_id: string;
  underlying: string;
  expiry: string;
  strike: number;
  option_right: 'call' | 'put';
  size: number;
  entry_price_usd: number;
  entry_iv: number | null;
  realized_pnl_usd: number;
  entry_ts: string | number;
}

interface TradeRow {
  underlying_price_usd?: number | null;
  trade_id: string;
  order_id: string | null;
  group_id: string | null;
  instrument_name: string;
  underlying: string;
  expiry: string;
  strike: number;
  option_right: 'call' | 'put';
  direction: 'buy' | 'sell';
  amount: number;
  price_usd: number;
  fee_usd: number | null;
  realized_pnl_usd: number | null;
  liquidity_role: 'maker' | 'taker' | null;
  traded_at: Date;
}

function* tradeBatches(trades: PersistedExchangeTrade[]) {
  const ids = new Set<string>();
  let batch: PersistedExchangeTrade[] = [];
  for (const trade of trades) {
    // PostgreSQL cannot update the same conflict target twice in one statement.
    if (batch.length === 250 || ids.has(trade.tradeId)) {
      yield batch;
      batch = [];
      ids.clear();
    }
    ids.add(trade.tradeId);
    batch.push(trade);
  }
  if (batch.length) yield batch;
}

export class PostgresExchangePortfolioLedgerStore implements ExchangePortfolioLedgerStore {
  readonly enabled = true;
  private pool: Pool | null = null;

  constructor(
    private readonly poolFactory: () => Pool,
    private readonly dailyMode: 'off' | 'write' | 'read' = 'off',
  ) {}

  static fromConnectionString(
    connectionString: string,
    dailyMode: 'off' | 'write' | 'read' = 'off',
  ): PostgresExchangePortfolioLedgerStore {
    return new PostgresExchangePortfolioLedgerStore(
      () =>
        createPgPool({
          connectionString,
          max: 2,
          connectionTimeoutMillis: 5_000,
          statement_timeout: 15_000,
          query_timeout: 15_000,
          idleTimeoutMillis: 10_000,
        }),
      dailyMode,
    );
  }

  async loadPositions(
    accountId: string,
    venue: ExchangePortfolioVenue,
  ): Promise<PersistedExchangePosition[]> {
    const result = await this.getPool().query<PositionRow>(
      `SELECT leg_id, underlying, expiry::text, strike, option_right, size,
              entry_price_usd, entry_iv, realized_pnl_usd, entry_ts
       FROM exchange_portfolio_positions
       WHERE account_id = $1 AND venue = $2
       ORDER BY expiry, strike, option_right`,
      [accountId, venue],
    );
    return result.rows.map((row) => ({
      legId: row.leg_id,
      underlying: row.underlying,
      expiry: row.expiry,
      strike: row.strike,
      optionRight: row.option_right,
      size: row.size,
      entryPriceUsd: row.entry_price_usd,
      entryIv: row.entry_iv,
      realizedPnlUsd: row.realized_pnl_usd,
      entryTs: Number(row.entry_ts),
    }));
  }

  async replacePositions(
    accountId: string,
    venue: ExchangePortfolioVenue,
    positions: PersistedExchangePosition[],
    observedAt: Date,
  ): Promise<void> {
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'DELETE FROM exchange_portfolio_positions WHERE account_id = $1 AND venue = $2',
        [accountId, venue],
      );
      for (const position of positions) {
        await client.query(
          `INSERT INTO exchange_portfolio_positions (
             account_id, venue, leg_id, underlying, expiry, strike, option_right, size,
             entry_price_usd, entry_iv, realized_pnl_usd, entry_ts, observed_at
           ) VALUES ($1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            accountId,
            venue,
            position.legId,
            position.underlying,
            position.expiry,
            position.strike,
            position.optionRight,
            position.size,
            position.entryPriceUsd,
            position.entryIv,
            position.realizedPnlUsd,
            position.entryTs,
            observedAt,
          ],
        );
      }
      await client.query(
        `INSERT INTO exchange_portfolio_sync (account_id, venue, positions_observed_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (account_id, venue) DO UPDATE
         SET positions_observed_at = EXCLUDED.positions_observed_at`,
        [accountId, venue, observedAt],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async upsertTrades(
    accountId: string,
    venue: ExchangePortfolioVenue,
    trades: PersistedExchangeTrade[],
    syncedAt: Date,
  ): Promise<void> {
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      if (this.dailyMode !== 'off') {
        await client.query(
          `INSERT INTO exchange_portfolio_sync (account_id,venue)
          VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [accountId, venue],
        );
        await client.query(
          'SELECT 1 FROM exchange_portfolio_sync WHERE account_id=$1 AND venue=$2 FOR UPDATE',
          [accountId, venue],
        );
      }
      for (const batch of tradeBatches(trades)) {
        const values: (string | number | Date | null)[] = [accountId, venue];
        const placeholders = batch.map((trade) => {
          const fields = [
            trade.tradeId,
            trade.orderId,
            trade.groupId,
            trade.instrumentName,
            trade.underlying,
            trade.expiry,
            trade.strike,
            trade.optionRight,
            trade.direction,
            trade.amount,
            trade.priceUsd,
            trade.feeUsd,
            trade.realizedPnlUsd,
            trade.liquidityRole,
            new Date(trade.timestampMs),
            trade.underlyingPriceUsd ?? null,
          ];
          const params = fields.map((field) => '$' + values.push(field));
          return `($1,$2,${params.join(',')})`;
        });
        await client.query(
          `INSERT INTO exchange_portfolio_trades (
             account_id, venue, trade_id, order_id, group_id, instrument_name, underlying,
             expiry, strike, option_right, direction, amount, price_usd, fee_usd,
             realized_pnl_usd, liquidity_role, traded_at, underlying_price_usd
           ) VALUES ${placeholders.join(',')}
           ON CONFLICT (account_id, venue, trade_id) DO UPDATE SET
             order_id = EXCLUDED.order_id,
             group_id = EXCLUDED.group_id,
             fee_usd = EXCLUDED.fee_usd,
             realized_pnl_usd = EXCLUDED.realized_pnl_usd,
             liquidity_role = EXCLUDED.liquidity_role,
             underlying_price_usd = EXCLUDED.underlying_price_usd
           WHERE (exchange_portfolio_trades.order_id, exchange_portfolio_trades.group_id,
             exchange_portfolio_trades.fee_usd, exchange_portfolio_trades.realized_pnl_usd,
             exchange_portfolio_trades.liquidity_role, exchange_portfolio_trades.underlying_price_usd)
           IS DISTINCT FROM (EXCLUDED.order_id, EXCLUDED.group_id, EXCLUDED.fee_usd,
             EXCLUDED.realized_pnl_usd, EXCLUDED.liquidity_role, EXCLUDED.underlying_price_usd)`,
          values,
        );
      }
      const historyFrom =
        trades.length === 0
          ? null
          : new Date(trades.reduce((min, trade) => Math.min(min, trade.timestampMs), Infinity));
      await client.query(
        `INSERT INTO exchange_portfolio_sync (
           account_id, venue, trades_synced_at, history_from
         ) VALUES ($1, $2, $3, $4)
         ON CONFLICT (account_id, venue) DO UPDATE SET
           trades_synced_at = EXCLUDED.trades_synced_at,
           history_from = CASE
             WHEN exchange_portfolio_sync.history_from IS NULL THEN EXCLUDED.history_from
             WHEN EXCLUDED.history_from IS NULL THEN exchange_portfolio_sync.history_from
             ELSE LEAST(exchange_portfolio_sync.history_from, EXCLUDED.history_from)
           END`,
        [accountId, venue, syncedAt, historyFrom],
      );
      if (this.dailyMode !== 'off') {
        await client.query('SELECT exchange_refresh_trade_days($1,$2,14)', [accountId, venue]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async loadTrades(
    accountId: string,
    venue: ExchangePortfolioVenue,
    limit: number,
    underlying?: string,
  ): Promise<PersistedExchangeTrade[]> {
    const result = await this.getPool().query<TradeRow>(
      `SELECT trade_id, order_id, group_id, instrument_name, underlying, expiry::text,
              strike, option_right, direction, amount, price_usd, fee_usd,
              realized_pnl_usd, liquidity_role, traded_at, underlying_price_usd
       FROM exchange_portfolio_trades
       WHERE account_id = $1 AND venue = $2
         AND ($4::text IS NULL OR underlying = $4)
       ORDER BY traded_at DESC, trade_id DESC
       LIMIT $3`,
      [accountId, venue, Math.max(1, Math.min(limit, 5_000)), underlying ?? null],
    );
    return result.rows.map((row) => ({
      tradeId: row.trade_id,
      orderId: row.order_id,
      groupId: row.group_id,
      instrumentName: row.instrument_name,
      underlying: row.underlying,
      expiry: row.expiry,
      strike: row.strike,
      optionRight: row.option_right,
      direction: row.direction,
      amount: row.amount,
      priceUsd: row.price_usd,
      feeUsd: row.fee_usd,
      realizedPnlUsd: row.realized_pnl_usd,
      liquidityRole: row.liquidity_role,
      timestampMs: row.traded_at.getTime(),
      underlyingPriceUsd: row.underlying_price_usd ?? null,
    }));
  }

  async loadTradeSummary(
    accountId: string,
    venue: ExchangePortfolioVenue,
    underlying?: string,
  ): Promise<ExchangeTradeSummary> {
    type SummaryRow = {
      trade_count: string;
      gross_buy_premium_usd: number;
      gross_sell_premium_usd: number;
      known_fees_usd: number | null;
      realized_pnl_usd: number | null;
      fills_without_fee: string;
      fills_without_realized_pnl: string;
      history_from: Date | null;
      last_trade_at: Date | null;
      trades_synced_at: Date | null;
    };
    const scope = [accountId, venue, underlying ?? null];
    const daily =
      this.dailyMode === 'read'
        ? await this.getPool().query<SummaryRow>(
            `SELECT coalesce(sum(t.fills),0)::text AS trade_count,
        coalesce(sum(t.bought),0) AS gross_buy_premium_usd,
        coalesce(sum(t.sold),0) AS gross_sell_premium_usd,
        sum(t.fees) AS known_fees_usd, sum(t.realized) AS realized_pnl_usd,
        coalesce(sum(t.missing_fees),0)::text AS fills_without_fee,
        coalesce(sum(t.missing_realized),0)::text AS fills_without_realized_pnl,
        min(t.first_fill) AS history_from, max(t.last_fill) AS last_trade_at,
        s.trades_synced_at
       FROM exchange_portfolio_sync s
       LEFT JOIN exchange_trade_daily t ON t.account_id=s.account_id AND t.venue=s.venue
         AND ($3::text IS NULL OR t.underlying = $3)
       WHERE s.account_id=$1 AND s.venue=$2 AND s.daily_initialized
         AND NOT EXISTS (SELECT 1 FROM exchange_trade_dirty_days d
           WHERE d.account_id=s.account_id AND d.venue=s.venue)
       GROUP BY s.trades_synced_at`,
            scope,
          )
        : null;
    const result = daily?.rows.length
      ? daily
      : await this.getPool().query<SummaryRow>(
          `SELECT
         COUNT(t.trade_id)::text AS trade_count,
         COALESCE(SUM(t.price_usd * t.amount) FILTER (WHERE t.direction = 'buy'), 0)
           AS gross_buy_premium_usd,
         COALESCE(SUM(t.price_usd * t.amount) FILTER (WHERE t.direction = 'sell'), 0)
           AS gross_sell_premium_usd,
         SUM(t.fee_usd) AS known_fees_usd,
         SUM(t.realized_pnl_usd) AS realized_pnl_usd,
         (COUNT(t.trade_id) - COUNT(t.fee_usd))::text AS fills_without_fee,
         (COUNT(t.trade_id) - COUNT(t.realized_pnl_usd))::text AS fills_without_realized_pnl,
         MIN(t.traded_at) AS history_from,
         MAX(t.traded_at) AS last_trade_at,
         MAX(s.trades_synced_at) AS trades_synced_at
       FROM exchange_portfolio_sync s
       LEFT JOIN exchange_portfolio_trades t
         ON t.account_id = s.account_id AND t.venue = s.venue
        AND ($3::text IS NULL OR t.underlying = $3)
       WHERE s.account_id = $1 AND s.venue = $2`,
          scope,
        );
    const row = result.rows[0];
    return {
      tradeCount: Number(row?.trade_count ?? 0),
      grossBuyPremiumUsd: Number(row?.gross_buy_premium_usd ?? 0),
      grossSellPremiumUsd: Number(row?.gross_sell_premium_usd ?? 0),
      knownFeesUsd: row?.known_fees_usd == null ? null : Number(row.known_fees_usd),
      realizedPnlUsd: row?.realized_pnl_usd == null ? null : Number(row.realized_pnl_usd),
      fillsWithoutFee: Number(row?.fills_without_fee ?? 0),
      fillsWithoutRealizedPnl: Number(row?.fills_without_realized_pnl ?? 0),
      historyFromMs: row?.history_from?.getTime() ?? null,
      lastTradeAtMs: row?.last_trade_at?.getTime() ?? null,
      lastSyncedAtMs: row?.trades_synced_at?.getTime() ?? null,
    };
  }

  async dispose(): Promise<void> {
    const pool = this.pool;
    this.pool = null;
    if (pool != null) await pool.end();
  }

  private getPool(): Pool {
    this.pool ??= this.poolFactory();
    return this.pool;
  }
}
