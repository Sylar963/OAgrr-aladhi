import type { Pool, PoolClient } from 'pg';
import {
  type FillEconomicsRowDb,
  mapFillEconomicsRow,
  mapPositionRow,
  mapTradeActivityRow,
  mapTradeNoteRow,
  mapTradePositionRow,
  mapTradeRow,
  type PaperAccountRow,
  type PaperFillEconomicsRow,
  type PaperFillRow,
  type PaperOrderRow,
  type PaperPositionRow,
  type PaperTradeActivityRow,
  type PaperTradeNoteRow,
  type PaperTradeOrderRow,
  type PaperTradePositionRow,
  type PaperTradeRow,
  type PositionRowDb,
  type TradeActivityRowDb,
  type TradeNoteRowDb,
  type TradePositionRowDb,
  type TradeRowDb,
} from './paper-trading-store.js';

export type PaperActorKind = 'user' | 'settlement' | 'auth' | 'funded' | 'system';

export interface PaperActor {
  readonly kind: PaperActorKind;
  readonly id: string;
}

export type PaperTransactionConflictReason =
  | 'account_missing'
  | 'version_conflict'
  | 'serialization'
  | 'deadlock'
  | 'lock_timeout'
  | 'stale_input';

export type PaperAccountTransactionResult<T> =
  | { status: 'committed'; value: T; stateVersion: string; changed: boolean }
  | { status: 'conflict'; reason: PaperTransactionConflictReason };

export class PaperCommitIndeterminateError extends Error {
  constructor() {
    super('Paper commit outcome is unknown; do not resubmit automatically');
    this.name = 'PaperCommitIndeterminateError';
  }
}

export class PaperPersistenceError extends Error {
  constructor(readonly sqlState: string | null) {
    super('Paper persistence failed');
    this.name = 'PaperPersistenceError';
  }
}

export class PaperTransactionInvalidatedError extends Error {
  constructor() {
    super('Paper account transaction is no longer active');
    this.name = 'PaperTransactionInvalidatedError';
  }
}

export class PaperAccountOwnershipError extends Error {
  constructor(entity: string) {
    super(`${entity} does not belong to the locked Paper account`);
    this.name = 'PaperAccountOwnershipError';
  }
}

export class PaperAccountStateInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaperAccountStateInvalidError';
  }
}

export interface PaperAccountTransactionOptions {
  accountId: string;
  expectedVersion: string | 'any';
  actor: PaperActor;
}

export interface PaperFillCashInput {
  fillId: string;
  deltaUsd: number;
  ts: Date;
}

export interface PaperActivityInput {
  tradeId: string | null;
  kind: string;
  summary: string;
  payload: unknown;
  ts: Date;
}

export interface PaperAccountTransaction {
  readonly accountId: string;
  readonly priorVersion: string;
  readonly nextVersion: string;
  readonly actor: PaperActor;

  abort(reason: 'stale_input' | 'version_conflict'): never;

  getAccount(): Promise<PaperAccountRow>;
  listPositions(): Promise<PaperPositionRow[]>;
  listExpiredOpenPositions(asOf: Date): Promise<PaperPositionRow[]>;
  sumCashLedger(): Promise<number>;
  listFillEconomics(): Promise<PaperFillEconomicsRow[]>;
  getTrade(tradeId: string): Promise<PaperTradeRow | null>;
  listTrades(status: 'open' | 'closed' | 'all'): Promise<PaperTradeRow[]>;
  listTradePositions(tradeId: string): Promise<PaperTradePositionRow[]>;

  insertOrder(row: PaperOrderRow): Promise<void>;
  insertFills(rows: PaperFillRow[]): Promise<void>;
  appendFillCash(entries: PaperFillCashInput[]): Promise<void>;
  upsertPositions(rows: PaperPositionRow[]): Promise<void>;
  insertTrade(row: PaperTradeRow): Promise<void>;
  updateTrade(row: PaperTradeRow): Promise<void>;
  insertTradeOrder(row: PaperTradeOrderRow): Promise<void>;
  upsertTradePositions(rows: PaperTradePositionRow[]): Promise<void>;
  insertTradeNote(row: PaperTradeNoteRow): Promise<PaperTradeNoteRow>;
  insertActivity(input: PaperActivityInput): Promise<PaperTradeActivityRow>;
}

export interface InitializePaperAccountInput {
  id: string;
  label: string;
  initialCashUsd: number;
  createdAt: Date;
  actor: PaperActor;
}

export type InitializePaperAccountResult =
  | { status: 'created'; account: PaperAccountRow; activity: PaperTradeActivityRow }
  | { status: 'already_initialized'; account: PaperAccountRow };

export interface PaperAccountTransactionTimeouts {
  lockTimeoutMs: number;
  statementTimeoutMs: number;
}

export const DEFAULT_PAPER_TRANSACTION_TIMEOUTS: PaperAccountTransactionTimeouts = {
  lockTimeoutMs: 2_000,
  statementTimeoutMs: 5_000,
};

const CONFLICT_BY_SQLSTATE: Readonly<Record<string, PaperTransactionConflictReason>> = {
  '40001': 'serialization',
  '40P01': 'deadlock',
  '55P03': 'lock_timeout',
};

class TransactionAbort {
  constructor(readonly reason: 'stale_input' | 'version_conflict') {}
}

export class PostgresPaperAccountTransactions {
  constructor(
    private readonly pool: Pool,
    private readonly timeouts: PaperAccountTransactionTimeouts = DEFAULT_PAPER_TRANSACTION_TIMEOUTS,
  ) {}

  async readAccountVersion(accountId: string): Promise<string | null> {
    const res = await this.pool.query<{ state_version: string }>(
      'SELECT state_version::text AS state_version FROM paper_accounts WHERE id = $1',
      [accountId],
    );
    return res.rows[0]?.state_version ?? null;
  }

  async withAccountTransaction<T>(
    options: PaperAccountTransactionOptions,
    fn: (tx: PaperAccountTransaction) => Promise<T>,
  ): Promise<PaperAccountTransactionResult<T>> {
    const { client, release } = await this.checkout();
    let tx: ScopedTransaction | null = null;
    try {
      await this.begin(client);
      const locked = await client.query<{ state_version: string }>(
        'SELECT state_version::text AS state_version FROM paper_accounts WHERE id = $1 FOR UPDATE',
        [options.accountId],
      );
      const priorVersion = locked.rows[0]?.state_version;
      if (priorVersion === undefined) {
        await rollback(client);
        return { status: 'conflict', reason: 'account_missing' };
      }
      if (options.expectedVersion !== 'any' && options.expectedVersion !== priorVersion) {
        await rollback(client);
        return { status: 'conflict', reason: 'version_conflict' };
      }

      tx = new ScopedTransaction(client, options.accountId, priorVersion, options.actor);
      let value: T;
      try {
        value = await fn(tx);
      } finally {
        tx.invalidate();
      }

      if (!tx.changed) {
        await rollback(client);
        return { status: 'committed', value, stateVersion: priorVersion, changed: false };
      }
      const bumped = await client.query<{ state_version: string }>(
        `UPDATE paper_accounts SET state_version = state_version + 1
         WHERE id = $1 RETURNING state_version::text AS state_version`,
        [options.accountId],
      );
      if (bumped.rows[0]?.state_version !== tx.nextVersion) {
        throw new PaperAccountStateInvalidError('account version advanced while locked');
      }
      try {
        await client.query('COMMIT');
      } catch (err) {
        release(err instanceof Error ? err : new Error(String(err)));
        throw new PaperCommitIndeterminateError();
      }
      return { status: 'committed', value, stateVersion: tx.nextVersion, changed: true };
    } catch (err) {
      if (err instanceof PaperCommitIndeterminateError) throw err;
      const rolledBack = await rollback(client).then(
        () => true,
        () => false,
      );
      if (!rolledBack) release(err instanceof Error ? err : new Error(String(err)));
      if (err instanceof TransactionAbort) return { status: 'conflict', reason: err.reason };
      const conflict = sqlStateOf(err) ? CONFLICT_BY_SQLSTATE[sqlStateOf(err)!] : undefined;
      if (conflict) return { status: 'conflict', reason: conflict };
      if (isDomainError(err)) throw err;
      throw new PaperPersistenceError(sqlStateOf(err));
    } finally {
      release();
    }
  }

  async initializeAccount(input: InitializePaperAccountInput): Promise<InitializePaperAccountResult> {
    const { client, release } = await this.checkout();
    try {
      await this.begin(client);
      const created = await client.query<{ id: string }>(
        `INSERT INTO paper_accounts (id, label, initial_cash_usd, created_at, state_version)
         VALUES ($1, $2, $3, $4, 0)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [input.id, input.label, input.initialCashUsd, input.createdAt],
      );
      const account: PaperAccountRow = {
        id: input.id,
        label: input.label,
        initialCashUsd: input.initialCashUsd,
        createdAt: input.createdAt,
      };

      if (created.rowCount === 1) {
        const activity = await client.query<TradeActivityRowDb>(
          `INSERT INTO paper_trade_activity
             (account_id, trade_id, kind, summary, payload, ts, account_state_version, actor_kind, actor_id)
           VALUES ($1, NULL, 'account_initialized', $2, $3::jsonb, $4, 0, $5, $6)
           RETURNING *`,
          [
            input.id,
            'Paper account initialized',
            JSON.stringify({ initialCashUsd: input.initialCashUsd }),
            input.createdAt,
            input.actor.kind,
            input.actor.id,
          ],
        );
        const activityRow = mapTradeActivityRow(activity.rows[0]!);
        await client.query(
          `INSERT INTO paper_cash_ledger
             (account_id, delta_usd, reason, ref_id, ts, account_state_version, actor_kind, actor_id)
           VALUES ($1, $2, 'init', $3, $4, 0, $5, $6)`,
          [
            input.id,
            input.initialCashUsd,
            activityRow.id,
            input.createdAt,
            input.actor.kind,
            input.actor.id,
          ],
        );
        try {
          await client.query('COMMIT');
        } catch (err) {
          release(err instanceof Error ? err : new Error(String(err)));
          throw new PaperCommitIndeterminateError();
        }
        return { status: 'created', account, activity: activityRow };
      }

      const existing = await client.query<{
        id: string;
        label: string;
        initial_cash_usd: string;
        created_at: Date;
      }>(
        `SELECT id, label, initial_cash_usd, created_at FROM paper_accounts WHERE id = $1 FOR UPDATE`,
        [input.id],
      );
      const inits = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM paper_cash_ledger WHERE account_id = $1 AND reason = 'init'`,
        [input.id],
      );
      await rollback(client);
      const row = existing.rows[0];
      if (!row || inits.rows[0]?.count !== '1') {
        throw new PaperAccountStateInvalidError('existing Paper account has no single initial cash row');
      }
      return {
        status: 'already_initialized',
        account: {
          id: row.id,
          label: row.label,
          initialCashUsd: Number(row.initial_cash_usd),
          createdAt: row.created_at,
        },
      };
    } catch (err) {
      if (err instanceof PaperCommitIndeterminateError) throw err;
      const rolledBack = await rollback(client).then(
        () => true,
        () => false,
      );
      if (!rolledBack) release(err instanceof Error ? err : new Error(String(err)));
      if (isDomainError(err)) throw err;
      throw new PaperPersistenceError(sqlStateOf(err));
    } finally {
      release();
    }
  }

  // A connection dropped while checked out emits 'error' on the client; without
  // a listener that event would crash the process instead of failing the call.
  private async checkout(): Promise<{ client: PoolClient; release: (err?: Error) => void }> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    const onClientError = (err: Error) => {
      broken = err;
    };
    client.on('error', onClientError);
    let released = false;
    const release = (err?: Error) => {
      if (released) return;
      released = true;
      client.off('error', onClientError);
      client.release(err ?? broken);
    };
    return { client, release };
  }

  private async begin(client: PoolClient): Promise<void> {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await client.query(`SET LOCAL lock_timeout = ${Math.trunc(this.timeouts.lockTimeoutMs)}`);
    await client.query(
      `SET LOCAL statement_timeout = ${Math.trunc(this.timeouts.statementTimeoutMs)}`,
    );
  }
}

async function rollback(client: PoolClient): Promise<void> {
  await client.query('ROLLBACK');
}

function sqlStateOf(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code;
    return typeof code === 'string' ? code : null;
  }
  return null;
}

function isDomainError(err: unknown): boolean {
  return err instanceof Error && sqlStateOf(err) === null && !isConnectionError(err);
}

function isConnectionError(err: Error): boolean {
  return /Connection terminated|ECONNRESET|ECONNREFUSED|EPIPE|Client has encountered a connection error/i.test(
    err.message,
  );
}

function canonicalPositionKey(row: {
  underlying: string;
  expiry: string;
  strike: number;
  optionRight: string;
}): string {
  return `${row.underlying}\u0000${row.expiry}\u0000${row.strike.toFixed(8).padStart(32, '0')}\u0000${row.optionRight}`;
}

class ScopedTransaction implements PaperAccountTransaction {
  readonly nextVersion: string;
  changed = false;
  private active = true;
  private readonly ownOrders = new Set<string>();
  private readonly ownFills = new Set<string>();
  private readonly ownTrades = new Set<string>();

  constructor(
    private readonly client: PoolClient,
    readonly accountId: string,
    readonly priorVersion: string,
    readonly actor: PaperActor,
  ) {
    this.nextVersion = (BigInt(priorVersion) + 1n).toString();
  }

  invalidate(): void {
    this.active = false;
  }

  abort(reason: 'stale_input' | 'version_conflict'): never {
    this.assertActive();
    throw new TransactionAbort(reason);
  }

  private assertActive(): void {
    if (!this.active) throw new PaperTransactionInvalidatedError();
  }

  private async query<R extends object>(sql: string, params: unknown[]): Promise<R[]> {
    this.assertActive();
    const res = await this.client.query<R>(sql, params);
    return res.rows;
  }

  private async write(sql: string, params: unknown[]): Promise<void> {
    await this.query(sql, params);
    this.changed = true;
  }

  private assertAccount(accountId: string, entity: string): void {
    if (accountId !== this.accountId) throw new PaperAccountOwnershipError(entity);
  }

  private async assertTrade(tradeId: string): Promise<void> {
    if (this.ownTrades.has(tradeId)) return;
    const rows = await this.query<{ account_id: string }>(
      'SELECT account_id FROM paper_trades WHERE id = $1',
      [tradeId],
    );
    if (rows[0]?.account_id !== this.accountId) throw new PaperAccountOwnershipError('trade');
    this.ownTrades.add(tradeId);
  }

  private async assertOrder(orderId: string): Promise<void> {
    if (this.ownOrders.has(orderId)) return;
    const rows = await this.query<{ account_id: string }>(
      'SELECT account_id FROM paper_orders WHERE id = $1',
      [orderId],
    );
    if (rows[0]?.account_id !== this.accountId) throw new PaperAccountOwnershipError('order');
    this.ownOrders.add(orderId);
  }

  async getAccount(): Promise<PaperAccountRow> {
    const rows = await this.query<{
      id: string;
      label: string;
      initial_cash_usd: string;
      created_at: Date;
    }>('SELECT id, label, initial_cash_usd, created_at FROM paper_accounts WHERE id = $1', [
      this.accountId,
    ]);
    const row = rows[0]!;
    return {
      id: row.id,
      label: row.label,
      initialCashUsd: Number(row.initial_cash_usd),
      createdAt: row.created_at,
    };
  }

  async listPositions(): Promise<PaperPositionRow[]> {
    const rows = await this.query<PositionRowDb>(
      `SELECT * FROM paper_positions WHERE account_id = $1
       ORDER BY underlying, expiry, strike, option_right`,
      [this.accountId],
    );
    return rows.map(mapPositionRow);
  }

  async listExpiredOpenPositions(asOf: Date): Promise<PaperPositionRow[]> {
    const rows = await this.query<PositionRowDb>(
      `SELECT * FROM paper_positions
       WHERE account_id = $1
         AND net_quantity <> 0
         AND expiry + TIME '08:00:00' <= ($2::timestamptz AT TIME ZONE 'UTC')
       ORDER BY underlying, expiry, strike, option_right`,
      [this.accountId, asOf],
    );
    return rows.map(mapPositionRow);
  }

  async sumCashLedger(): Promise<number> {
    const rows = await this.query<{ total: string }>(
      `SELECT COALESCE(SUM(delta_usd), 0)::text AS total FROM paper_cash_ledger WHERE account_id = $1`,
      [this.accountId],
    );
    return Number(rows[0]?.total ?? '0');
  }

  async listFillEconomics(): Promise<PaperFillEconomicsRow[]> {
    const rows = await this.query<FillEconomicsRowDb>(
      `SELECT f.underlying, f.expiry, f.strike, f.option_right,
         SUM(CASE WHEN f.side = 'sell' THEN f.price_usd * f.quantity
                  ELSE -f.price_usd * f.quantity END)::text AS premium_cash_flow_usd,
         SUM(f.fees_usd)::text AS fees_usd
       FROM paper_fills f
       JOIN paper_orders o ON o.id = f.order_id
       WHERE o.account_id = $1
       GROUP BY f.underlying, f.expiry, f.strike, f.option_right`,
      [this.accountId],
    );
    return rows.map(mapFillEconomicsRow);
  }

  async getTrade(tradeId: string): Promise<PaperTradeRow | null> {
    const rows = await this.query<TradeRowDb>(
      'SELECT * FROM paper_trades WHERE id = $1 AND account_id = $2',
      [tradeId, this.accountId],
    );
    const row = rows[0];
    if (!row) return null;
    this.ownTrades.add(tradeId);
    return mapTradeRow(row);
  }

  async listTrades(status: 'open' | 'closed' | 'all'): Promise<PaperTradeRow[]> {
    const rows = await this.query<TradeRowDb>(
      `SELECT * FROM paper_trades
       WHERE account_id = $1 AND ($2 = 'all' OR status = $2)
       ORDER BY id`,
      [this.accountId, status],
    );
    for (const row of rows) this.ownTrades.add(row.id);
    return rows.map(mapTradeRow);
  }

  async listTradePositions(tradeId: string): Promise<PaperTradePositionRow[]> {
    await this.assertTrade(tradeId);
    const rows = await this.query<TradePositionRowDb>(
      `SELECT * FROM paper_trade_positions WHERE trade_id = $1
       ORDER BY underlying, expiry, strike, option_right`,
      [tradeId],
    );
    return rows.map(mapTradePositionRow);
  }

  async insertOrder(row: PaperOrderRow): Promise<void> {
    this.assertAccount(row.accountId, 'order');
    await this.write(
      `INSERT INTO paper_orders (
         id, client_order_id, account_id, mode, kind, status,
         legs, submitted_at, filled_at, rejection_reason, total_debit_usd,
         account_state_version, actor_kind, actor_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13, $14)`,
      [
        row.id,
        row.clientOrderId,
        row.accountId,
        row.mode,
        row.kind,
        row.status,
        JSON.stringify(row.legs),
        row.submittedAt,
        row.filledAt,
        row.rejectionReason,
        row.totalDebitUsd,
        this.nextVersion,
        this.actor.kind,
        this.actor.id,
      ],
    );
    this.ownOrders.add(row.id);
  }

  async insertFills(rows: PaperFillRow[]): Promise<void> {
    const ordered = [...rows].sort(
      (a, b) => a.legIndex - b.legIndex || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    for (const row of ordered) {
      await this.assertOrder(row.orderId);
      await this.write(
        `INSERT INTO paper_fills (
           id, order_id, leg_index, venue, side, option_right,
           underlying, expiry, strike, quantity, requested_quantity,
           quantity_unit, contract_multiplier_base, native_quantity, requested_native_quantity,
           native_min_quantity, native_quantity_step, native_price_tick,
           price_usd, fees_usd, slippage_usd, partial_fill,
           benchmark_bid_usd, benchmark_ask_usd, benchmark_mid_usd, underlying_spot_usd,
           source, filled_at, iv
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
                   $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29)`,
        [
          row.id,
          row.orderId,
          row.legIndex,
          row.venue,
          row.side,
          row.optionRight,
          row.underlying,
          row.expiry,
          row.strike,
          row.quantity,
          row.requestedQuantity,
          row.quantityUnit,
          row.contractMultiplierBase,
          row.nativeQuantity,
          row.requestedNativeQuantity,
          row.nativeMinQuantity,
          row.nativeQuantityStep,
          row.nativePriceTick,
          row.priceUsd,
          row.feesUsd,
          row.slippageUsd,
          row.partialFill,
          row.benchmarkBidUsd,
          row.benchmarkAskUsd,
          row.benchmarkMidUsd,
          row.underlyingSpotUsd,
          row.source,
          row.filledAt,
          row.iv ?? null,
        ],
      );
      this.ownFills.add(row.id);
    }
  }

  async appendFillCash(entries: PaperFillCashInput[]): Promise<void> {
    for (const entry of entries) {
      if (!this.ownFills.has(entry.fillId)) throw new PaperAccountOwnershipError('fill');
      await this.write(
        `INSERT INTO paper_cash_ledger
           (account_id, delta_usd, reason, ref_id, ts, account_state_version, actor_kind, actor_id)
         VALUES ($1, $2, 'fill', $3, $4, $5, $6, $7)`,
        [
          this.accountId,
          entry.deltaUsd,
          entry.fillId,
          entry.ts,
          this.nextVersion,
          this.actor.kind,
          this.actor.id,
        ],
      );
    }
  }

  async upsertPositions(rows: PaperPositionRow[]): Promise<void> {
    const ordered = [...rows].sort((a, b) =>
      canonicalPositionKey(a) < canonicalPositionKey(b) ? -1 : 1,
    );
    for (const row of ordered) {
      this.assertAccount(row.accountId, 'position');
      await this.write(
        `INSERT INTO paper_positions (
           account_id, underlying, expiry, strike, option_right,
           net_quantity, avg_entry_price_usd, avg_entry_iv, realized_pnl_usd, opened_at, last_fill_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (account_id, underlying, expiry, strike, option_right)
         DO UPDATE SET
           net_quantity = EXCLUDED.net_quantity,
           avg_entry_price_usd = EXCLUDED.avg_entry_price_usd,
           avg_entry_iv = EXCLUDED.avg_entry_iv,
           realized_pnl_usd = EXCLUDED.realized_pnl_usd,
           opened_at = EXCLUDED.opened_at,
           last_fill_at = EXCLUDED.last_fill_at`,
        [
          row.accountId,
          row.underlying,
          row.expiry,
          row.strike,
          row.optionRight,
          row.netQuantity,
          row.avgEntryPriceUsd,
          row.avgEntryIv,
          row.realizedPnlUsd,
          row.openedAt,
          row.lastFillAt,
        ],
      );
    }
  }

  async insertTrade(row: PaperTradeRow): Promise<void> {
    this.assertAccount(row.accountId, 'trade');
    await this.write(
      `INSERT INTO paper_trades (
         id, account_id, underlying, label, strategy_name, status,
         entry_spot_usd, opened_at, closed_at, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        row.id,
        row.accountId,
        row.underlying,
        row.label,
        row.strategyName,
        row.status,
        row.entrySpotUsd,
        row.openedAt,
        row.closedAt,
        row.createdAt,
      ],
    );
    this.ownTrades.add(row.id);
  }

  async updateTrade(row: PaperTradeRow): Promise<void> {
    this.assertAccount(row.accountId, 'trade');
    await this.assertTrade(row.id);
    await this.write(
      `UPDATE paper_trades
       SET label = $2, strategy_name = $3, status = $4, entry_spot_usd = $5,
           opened_at = $6, closed_at = $7
       WHERE id = $1 AND account_id = $8`,
      [
        row.id,
        row.label,
        row.strategyName,
        row.status,
        row.entrySpotUsd,
        row.openedAt,
        row.closedAt,
        this.accountId,
      ],
    );
  }

  async insertTradeOrder(row: PaperTradeOrderRow): Promise<void> {
    await this.assertTrade(row.tradeId);
    await this.assertOrder(row.orderId);
    await this.write(
      `INSERT INTO paper_trade_orders (trade_id, order_id, intent, created_at)
       VALUES ($1, $2, $3, $4)`,
      [row.tradeId, row.orderId, row.intent, row.createdAt],
    );
  }

  async upsertTradePositions(rows: PaperTradePositionRow[]): Promise<void> {
    const ordered = [...rows].sort((a, b) => {
      if (a.tradeId !== b.tradeId) return a.tradeId < b.tradeId ? -1 : 1;
      return canonicalPositionKey(a) < canonicalPositionKey(b) ? -1 : 1;
    });
    for (const row of ordered) {
      await this.assertTrade(row.tradeId);
      await this.write(
        `INSERT INTO paper_trade_positions (
           trade_id, underlying, expiry, strike, option_right,
           net_quantity, avg_entry_price_usd, avg_entry_iv, realized_pnl_usd, opened_at, last_fill_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (trade_id, underlying, expiry, strike, option_right)
         DO UPDATE SET
           net_quantity = EXCLUDED.net_quantity,
           avg_entry_price_usd = EXCLUDED.avg_entry_price_usd,
           avg_entry_iv = EXCLUDED.avg_entry_iv,
           realized_pnl_usd = EXCLUDED.realized_pnl_usd,
           opened_at = EXCLUDED.opened_at,
           last_fill_at = EXCLUDED.last_fill_at`,
        [
          row.tradeId,
          row.underlying,
          row.expiry,
          row.strike,
          row.optionRight,
          row.netQuantity,
          row.avgEntryPriceUsd,
          row.avgEntryIv,
          row.realizedPnlUsd,
          row.openedAt,
          row.lastFillAt,
        ],
      );
    }
  }

  async insertTradeNote(row: PaperTradeNoteRow): Promise<PaperTradeNoteRow> {
    await this.assertTrade(row.tradeId);
    const rows = await this.query<TradeNoteRowDb>(
      `INSERT INTO paper_trade_notes
         (id, trade_id, kind, content, tags, created_at, account_state_version, actor_kind, actor_id)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)
       RETURNING *`,
      [
        row.id,
        row.tradeId,
        row.kind,
        row.content,
        JSON.stringify(row.tags),
        row.createdAt,
        this.nextVersion,
        this.actor.kind,
        this.actor.id,
      ],
    );
    this.changed = true;
    return mapTradeNoteRow(rows[0]!);
  }

  async insertActivity(input: PaperActivityInput): Promise<PaperTradeActivityRow> {
    if (input.tradeId !== null) await this.assertTrade(input.tradeId);
    const rows = await this.query<TradeActivityRowDb>(
      `INSERT INTO paper_trade_activity
         (account_id, trade_id, kind, summary, payload, ts, account_state_version, actor_kind, actor_id)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)
       RETURNING *`,
      [
        this.accountId,
        input.tradeId,
        input.kind,
        input.summary,
        JSON.stringify(input.payload ?? null),
        input.ts,
        this.nextVersion,
        this.actor.kind,
        this.actor.id,
      ],
    );
    this.changed = true;
    return mapTradeActivityRow(rows[0]!);
  }
}
