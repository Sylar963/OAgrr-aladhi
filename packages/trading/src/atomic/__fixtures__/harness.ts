import type { VenueId } from '@oggregator/core';
import {
  type PaperAccountTransaction,
  type PaperAccountTransactionOptions,
  type PaperAccountTransactionResult,
  PostgresPaperAccountTransactions,
  PostgresPaperTradingStore,
} from '@oggregator/db';
import type { IsolatedDatabase } from '@oggregator/db/test-support';
import type { PlannedFill } from '../../adapters/paper-fill-engine.js';
import { type Fill, newFillId } from '../../book/fill.js';
import type { Order } from '../../book/order.js';
import type { Clock } from '../../gateways/clock.js';
import type { QuoteKey } from '../../gateways/quote-provider.js';
import type { ApproximationMarginEngine } from '../../risk/approximation-margin-engine.js';
import type { ExecutionMarketGateway, MarketInput } from '../market-input.js';
import { AtomicPaperExecutor, type OrderPlanner } from '../paper-executor.js';

export const T0 = new Date('2026-10-16T12:00:00.000Z');
export const USER = { kind: 'user', id: 'usr_test' } as const;

export class MutableClock implements Clock {
  constructor(public current: Date = T0) {}
  now(): Date {
    return new Date(this.current.getTime());
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class FakePlanner implements OrderPlanner {
  quoteAgeMs = 0;
  calls = 0;
  beforePlan: (() => Promise<void>) | null = null;

  constructor(
    private readonly clock: MutableClock,
    private readonly priceUsd = 1_000,
    private readonly feesUsd = 2,
  ) {}

  async planOrder(order: Order, _venueFilter: VenueId[]): Promise<PlannedFill[]> {
    this.calls += 1;
    if (this.beforePlan) await this.beforePlan();
    const now = this.clock.now();
    return order.legs.map((leg) => {
      const fill: Fill = {
        id: newFillId(),
        orderId: order.id,
        legIndex: leg.index,
        venue: 'deribit',
        side: leg.side,
        optionRight: leg.optionRight,
        underlying: leg.underlying,
        expiry: leg.expiry,
        strike: leg.strike,
        quantity: leg.quantity,
        requestedQuantity: leg.quantity,
        quantityUnit: 'base',
        contractMultiplierBase: 1,
        nativeQuantity: leg.quantity,
        requestedNativeQuantity: leg.quantity,
        nativeMinQuantity: 0.1,
        nativeQuantityStep: 0.1,
        nativePriceTick: 0.0005,
        priceUsd: this.priceUsd,
        iv: 0.55,
        feesUsd: this.feesUsd * leg.quantity,
        slippageUsd: 0,
        partialFill: false,
        benchmarkBidUsd: this.priceUsd - 5,
        benchmarkAskUsd: this.priceUsd,
        benchmarkMidUsd: this.priceUsd - 2.5,
        underlyingSpotUsd: 100_000,
        source: 'paper',
        filledAt: now,
      };
      return { fill, quoteAsOfMs: now.getTime() - this.quoteAgeMs };
    });
  }
}

export class FakeMarket {
  marks = new Map<string, MarketInput | null>();
  spot: MarketInput | null = null;

  constructor(private readonly clock: MutableClock) {}

  async markInput(key: QuoteKey): Promise<MarketInput | null> {
    const id = `${key.underlying}|${key.expiry}|${key.strike}|${key.optionRight}`;
    if (this.marks.has(id)) return this.marks.get(id) ?? null;
    return { value: 1_000, source: 'fake', asOfMs: this.clock.now().getTime() };
  }

  async spotInput(): Promise<MarketInput | null> {
    return this.spot ?? { value: 100_000, source: 'fake', asOfMs: this.clock.now().getTime() };
  }
}

// Throws after the Nth write inside a transaction to prove complete rollback.
export class FailingTransactions {
  failAtWrite: number | null = null;
  writes: string[] = [];

  constructor(private readonly inner: PostgresPaperAccountTransactions) {}

  readAccountVersion(accountId: string): Promise<string | null> {
    return this.inner.readAccountVersion(accountId);
  }

  initializeAccount(...args: Parameters<PostgresPaperAccountTransactions['initializeAccount']>) {
    return this.inner.initializeAccount(...args);
  }

  withAccountTransaction<T>(
    options: PaperAccountTransactionOptions,
    fn: (tx: PaperAccountTransaction) => Promise<T>,
  ): Promise<PaperAccountTransactionResult<T>> {
    return this.inner.withAccountTransaction(options, (tx) => fn(this.wrap(tx)));
  }

  private wrap(tx: PaperAccountTransaction): PaperAccountTransaction {
    const writeMethods = new Set([
      'insertOrder',
      'insertFills',
      'appendFillCash',
      'upsertPositions',
      'insertTrade',
      'updateTrade',
      'insertTradeOrder',
      'upsertTradePositions',
      'insertTradeNote',
      'insertActivity',
    ]);
    return new Proxy(tx, {
      get: (target, prop, receiver) => {
        const value = Reflect.get(target, prop, receiver);
        if (typeof prop !== 'string' || !writeMethods.has(prop) || typeof value !== 'function') {
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return async (...args: unknown[]) => {
          const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          this.writes.push(prop);
          if (this.failAtWrite !== null && this.writes.length === this.failAtWrite) {
            throw new Error(`injected failure after ${prop}`);
          }
          return result;
        };
      },
    });
  }
}

export interface ExecutorRig {
  db: IsolatedDatabase;
  store: PostgresPaperTradingStore;
  transactions: PostgresPaperAccountTransactions;
  failing: FailingTransactions;
  clock: MutableClock;
  planner: FakePlanner;
  market: FakeMarket;
  executor: AtomicPaperExecutor;
  failingExecutor: AtomicPaperExecutor;
}

export function buildRig(
  db: IsolatedDatabase,
  options: { margin?: ApproximationMarginEngine | null; poolMax?: number } = {},
): ExecutorRig {
  const pool = db.newPool(options.poolMax ?? 16);
  const store = new PostgresPaperTradingStore(pool);
  const transactions = new PostgresPaperAccountTransactions(pool);
  const failing = new FailingTransactions(transactions);
  const clock = new MutableClock();
  const planner = new FakePlanner(clock);
  const market = new FakeMarket(clock);
  const deps = {
    reads: store,
    fillEngine: planner,
    market: market as unknown as ExecutionMarketGateway,
    margin: options.margin ?? null,
    clock,
  };
  return {
    db,
    store,
    transactions,
    failing,
    clock,
    planner,
    market,
    executor: new AtomicPaperExecutor({ ...deps, transactions }),
    failingExecutor: new AtomicPaperExecutor({ ...deps, transactions: failing }),
  };
}

let accountSeq = 0;
export async function newAccount(rig: ExecutorRig, cash = 1_000_000): Promise<string> {
  accountSeq += 1;
  const id = `acct_${process.pid}_${accountSeq}`;
  await rig.executor.initializeAccount({
    id,
    label: id,
    initialCashUsd: cash,
    createdAt: T0,
    actor: { kind: 'auth', id: 'usr_test' },
  });
  return id;
}

export async function accountRowCounts(
  db: IsolatedDatabase,
  accountId: string,
): Promise<Record<string, number>> {
  const q = async (sql: string) =>
    Number((await db.pool.query<{ n: string }>(sql, [accountId])).rows[0]!.n);
  return {
    orders: await q(`SELECT COUNT(*)::text AS n FROM paper_orders WHERE account_id = $1`),
    fills: await q(
      `SELECT COUNT(*)::text AS n FROM paper_fills f JOIN paper_orders o ON o.id = f.order_id WHERE o.account_id = $1`,
    ),
    positions: await q(`SELECT COUNT(*)::text AS n FROM paper_positions WHERE account_id = $1`),
    cash: await q(`SELECT COUNT(*)::text AS n FROM paper_cash_ledger WHERE account_id = $1`),
    trades: await q(`SELECT COUNT(*)::text AS n FROM paper_trades WHERE account_id = $1`),
    tradeOrders: await q(
      `SELECT COUNT(*)::text AS n FROM paper_trade_orders t JOIN paper_trades p ON p.id = t.trade_id WHERE p.account_id = $1`,
    ),
    tradePositions: await q(
      `SELECT COUNT(*)::text AS n FROM paper_trade_positions t JOIN paper_trades p ON p.id = t.trade_id WHERE p.account_id = $1`,
    ),
    notes: await q(
      `SELECT COUNT(*)::text AS n FROM paper_trade_notes t JOIN paper_trades p ON p.id = t.trade_id WHERE p.account_id = $1`,
    ),
    activity: await q(`SELECT COUNT(*)::text AS n FROM paper_trade_activity WHERE account_id = $1`),
  };
}

export const BTC_CALL = {
  underlying: 'BTC',
  expiry: '2026-12-25',
  strike: 100_000,
  optionRight: 'call',
} as const;

export function leg(side: 'buy' | 'sell', quantity: number, instrument: typeof BTC_CALL | {
  underlying: string;
  expiry: string;
  strike: number;
  optionRight: 'call' | 'put';
} = BTC_CALL) {
  return { ...instrument, side, quantity, quantityUnit: 'base' as const, preferredVenues: null };
}
