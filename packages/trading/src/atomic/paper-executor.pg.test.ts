import { createIsolatedDatabase, type IsolatedDatabase } from '@oggregator/db/test-support';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InsufficientMarginError, MarginCheckUnavailableError } from '../book/errors.js';
import { ApproximationMarginEngine } from '../risk/approximation-margin-engine.js';
import type { QuoteProvider } from '../gateways/quote-provider.js';
import {
  accountRowCounts,
  BTC_CALL,
  buildRig,
  type ExecutorRig,
  leg,
  newAccount,
  USER,
} from './__fixtures__/harness.js';
import {
  PaperAccountMissingError,
  PaperConflictError,
  TradeFlatError,
} from './errors.js';

let db: IsolatedDatabase;
let rig: ExecutorRig;

beforeAll(async () => {
  db = await createIsolatedDatabase();
});

afterAll(async () => {
  await db.drop();
});

beforeEach(() => {
  rig = buildRig(db);
});

let ids = 0;
const nextId = (prefix: string) => () => `${prefix}_${process.pid}_${++ids}`;

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function openTrade(accountId: string, quantity = 1) {
  return rig.executor.openTrade({
    accountId,
    actor: USER,
    legs: [leg('buy', quantity)],
    venueFilter: [],
    trade: { label: 'Long call', strategyName: 'Long call', underlying: 'BTC', notes: [] },
    newTradeId: nextId('trd'),
    newNoteId: nextId('ptn'),
  });
}

describe('direct order', () => {
  it('commits order, fills with IV, position, and one cash row per fill as one version', async () => {
    const accountId = await newAccount(rig);
    const result = await rig.executor.placeOrder({
      accountId,
      actor: USER,
      legs: [leg('buy', 2)],
      venueFilter: [],
    });
    expect(result.stateVersion).toBe('1');
    expect(result.order.status).toBe('filled');
    const fill = result.fills[0]!;
    const cash = await db.pool.query(
      `SELECT delta_usd::float8 AS delta, account_state_version::text AS v, actor_id
       FROM paper_cash_ledger WHERE ref_id = $1`,
      [fill.id],
    );
    expect(cash.rows).toEqual([{ delta: -2004, v: '1', actor_id: 'usr_test' }]);
    const iv = await db.pool.query(`SELECT iv::float8 AS iv FROM paper_fills WHERE id = $1`, [fill.id]);
    expect(iv.rows[0].iv).toBe(0.55);
    const [position] = await rig.store.listPositions(accountId);
    expect(position).toMatchObject({ netQuantity: 2, avgEntryPriceUsd: 1000, avgEntryIv: 0.55 });
  });

  it('fails closed for a missing account without writing', async () => {
    await expect(
      rig.executor.placeOrder({ accountId: 'acct_none', actor: USER, legs: [leg('buy', 1)], venueFilter: [] }),
    ).rejects.toBeInstanceOf(PaperAccountMissingError);
  });

  it('re-plans when the planned quote went stale before commit', async () => {
    const accountId = await newAccount(rig);
    const original = rig.planner.planOrder.bind(rig.planner);
    rig.planner.planOrder = async (order, venues) => {
      rig.planner.quoteAgeMs = rig.planner.calls === 0 ? 59_999 : 0;
      const planned = await original(order, venues);
      rig.clock.advance(5);
      return planned;
    };
    const result = await rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 1)], venueFilter: [] });
    expect(rig.planner.calls).toBe(2);
    expect(result.stateVersion).toBe('1');
  });

  it('returns a retryable conflict with zero rows when every plan is stale at commit', async () => {
    const accountId = await newAccount(rig);
    const before = await accountRowCounts(db, accountId);
    rig.planner.quoteAgeMs = 60_001;
    await expect(
      rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 1)], venueFilter: [] }),
    ).rejects.toBeInstanceOf(PaperConflictError);
    expect(rig.planner.calls).toBe(3);
    expect(await accountRowCounts(db, accountId)).toEqual(before);
    expect(await rig.transactions.readAccountVersion(accountId)).toBe('0');
  });
});

describe('failure injection rolls back every command-owned row', () => {
  it.each([1, 2, 3, 4])('direct order fails after write %i', async (n) => {
    const accountId = await newAccount(rig);
    const before = await accountRowCounts(db, accountId);
    rig.failing.failAtWrite = n;
    await expect(
      rig.failingExecutor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 1)], venueFilter: [] }),
    ).rejects.toThrow(/injected failure/);
    expect(await accountRowCounts(db, accountId)).toEqual(before);
    expect(await rig.transactions.readAccountVersion(accountId)).toBe('0');
  });

  it('enumerates every write of a trade open with notes and rolls back each prefix', async () => {
    const probeAccount = await newAccount(rig);
    rig.failing.writes = [];
    rig.failing.failAtWrite = null;
    const open = (accountId: string) =>
      rig.failingExecutor.openTrade({
        accountId,
        actor: USER,
        legs: [leg('buy', 1)],
        venueFilter: [],
        trade: {
          label: 'L',
          strategyName: 'S',
          underlying: 'BTC',
          notes: [
            { kind: 'thesis', content: 'up', tags: [] },
            { kind: 'invalidation', content: 'down', tags: [] },
          ],
        },
        newTradeId: nextId('trd'),
        newNoteId: nextId('ptn'),
      });
    await open(probeAccount);
    const writes = [...rig.failing.writes];
    expect(writes).toEqual([
      'insertOrder',
      'insertFills',
      'upsertPositions',
      'appendFillCash',
      'insertTrade',
      'insertTradeOrder',
      'upsertTradePositions',
      'insertActivity',
      'insertActivity',
      'insertTradeNote',
      'insertActivity',
      'insertTradeNote',
      'insertActivity',
    ]);
    for (let n = 1; n <= writes.length; n += 1) {
      const accountId = await newAccount(rig);
      const before = await accountRowCounts(db, accountId);
      rig.failing.writes = [];
      rig.failing.failAtWrite = n;
      await expect(open(accountId)).rejects.toThrow(/injected failure/);
      expect(await accountRowCounts(db, accountId)).toEqual(before);
    }
  });

  it('rolls back a close at its lifecycle write', async () => {
    const accountId = await newAccount(rig);
    const opened = await openTrade(accountId);
    rig.failing.writes = [];
    rig.failing.failAtWrite = null;
    const probe = await newAccount(rig);
    const probeTrade = await openTrade(probe);
    await rig.failingExecutor.adjustTrade({
      accountId: probe,
      actor: USER,
      tradeId: probeTrade.trade.id,
      intent: 'close',
      fraction: 1,
    });
    const writes = [...rig.failing.writes];
    expect(writes).toContain('updateTrade');
    for (let n = 1; n <= writes.length; n += 1) {
      const before = await accountRowCounts(db, accountId);
      const version = await rig.transactions.readAccountVersion(accountId);
      rig.failing.writes = [];
      rig.failing.failAtWrite = n;
      await expect(
        rig.failingExecutor.adjustTrade({
          accountId,
          actor: USER,
          tradeId: opened.trade.id,
          intent: 'close',
          fraction: 1,
        }),
      ).rejects.toThrow(/injected failure/);
      expect(await accountRowCounts(db, accountId)).toEqual(before);
      expect(await rig.transactions.readAccountVersion(accountId)).toBe(version);
    }
  });
});

describe('concurrency', () => {
  it('serializes 16 concurrent same-instrument orders without losing state', async () => {
    const accountId = await newAccount(rig);
    const results = await Promise.all(
      Array.from({ length: 16 }, () =>
        rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 1)], venueFilter: [] }),
      ),
    );
    expect(new Set(results.map((r) => r.stateVersion)).size).toBe(16);
    const [position] = await rig.store.listPositions(accountId);
    expect(position?.netQuantity).toBe(16);
    expect(await accountRowCounts(db, accountId)).toMatchObject({ orders: 16, fills: 16, cash: 17 });
    expect(await rig.store.sumCashLedger(accountId)).toBeCloseTo(1_000_000 - 16 * 1_002, 6);
  });

  it('serializes different instruments in one account', async () => {
    const accountId = await newAccount(rig);
    await Promise.all(
      [90_000, 95_000, 100_000, 105_000].map((strike) =>
        rig.executor.placeOrder({
          accountId,
          actor: USER,
          legs: [leg('sell', 1, { ...BTC_CALL, strike })],
          venueFilter: [],
        }),
      ),
    );
    expect(await rig.transactions.readAccountVersion(accountId)).toBe('4');
    expect(await rig.store.listPositions(accountId)).toHaveLength(4);
  });

  it('lets only one of two concurrent full closes close the trade', async () => {
    const accountId = await newAccount(rig);
    const opened = await openTrade(accountId, 3);
    const bothPlanned = deferred();
    let planned = 0;
    rig.planner.beforePlan = async () => {
      planned += 1;
      if (planned === 2) bothPlanned.resolve();
      if (planned <= 2) await bothPlanned.promise;
    };
    const close = () =>
      rig.executor.adjustTrade({ accountId, actor: USER, tradeId: opened.trade.id, intent: 'close', fraction: 1 });
    const results = await Promise.allSettled([close(), close()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(TradeFlatError);
    const [position] = await rig.store.listPositions(accountId);
    expect(position?.netQuantity).toBe(0);
    expect((await rig.store.getTrade(opened.trade.id))?.status).toBe('closed');
  });

  it('regenerates a reduce after a concurrent close and never over-closes', async () => {
    const accountId = await newAccount(rig);
    const opened = await openTrade(accountId, 4);
    const bothPlanned = deferred();
    let planned = 0;
    rig.planner.beforePlan = async () => {
      planned += 1;
      if (planned === 2) bothPlanned.resolve();
      if (planned <= 2) await bothPlanned.promise;
    };
    const results = await Promise.allSettled([
      rig.executor.adjustTrade({ accountId, actor: USER, tradeId: opened.trade.id, intent: 'reduce', fraction: 0.5 }),
      rig.executor.adjustTrade({ accountId, actor: USER, tradeId: opened.trade.id, intent: 'close', fraction: 1 }),
    ]);
    const [position] = await rig.store.listPositions(accountId);
    expect(position!.netQuantity).toBeGreaterThanOrEqual(0);
    const tradePositions = await rig.store.listTradePositions(opened.trade.id);
    expect(tradePositions[0]!.netQuantity).toBe(position!.netQuantity);
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
  });

  it('serializes a note against a close on the same account', async () => {
    const accountId = await newAccount(rig);
    const opened = await openTrade(accountId);
    const before = await rig.transactions.readAccountVersion(accountId);
    await Promise.all([
      rig.executor.addNote({
        accountId,
        actor: USER,
        tradeId: opened.trade.id,
        noteId: nextId('ptn')(),
        note: { kind: 'review', content: 'done', tags: [] },
      }),
      rig.executor.adjustTrade({ accountId, actor: USER, tradeId: opened.trade.id, intent: 'close', fraction: 1 }),
    ]);
    expect(BigInt((await rig.transactions.readAccountVersion(accountId))!) - BigInt(before!)).toBe(2n);
  });
});

describe('settlement', () => {
  const EXPIRED = { underlying: 'BTC', expiry: '2026-10-09', strike: 90_000, optionRight: 'call' } as const;
  const AS_OF = new Date('2026-10-16T08:05:00Z');

  async function settle(accountId: string) {
    return rig.executor.settleAccount({
      accountId,
      actor: { kind: 'settlement', id: 'settlement-cron' },
      asOf: AS_OF,
      resolveSpot: async () => 95_000,
      attributionVenue: async () => 'deribit',
    });
  }

  it('settles offsetting open trades even when the account nets flat', async () => {
    const accountId = await newAccount(rig);
    const open = (side: 'buy' | 'sell') =>
      rig.executor.openTrade({
        accountId,
        actor: USER,
        legs: [leg(side, 1, EXPIRED)],
        venueFilter: [],
        trade: { label: side, strategyName: side, underlying: 'BTC', notes: [] },
        newTradeId: nextId('trd'),
        newNoteId: nextId('ptn'),
      });
    const long = await open('buy');
    const short = await open('sell');
    expect((await rig.store.listPositions(accountId))[0]!.netQuantity).toBe(0);
    const result = await settle(accountId);
    expect(result.events.map((e) => e.tradeId).sort()).toEqual([long.trade.id, short.trade.id].sort());
    expect((await rig.store.getTrade(long.trade.id))?.status).toBe('closed');
    expect((await rig.store.getTrade(short.trade.id))?.status).toBe('closed');
  });

  it('settles residual account quantity that no trade owns', async () => {
    const accountId = await newAccount(rig);
    await rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 2, EXPIRED)], venueFilter: [] });
    const result = await settle(accountId);
    expect(result.events).toHaveLength(1);
    expect(result.events[0]!.fill).toMatchObject({ side: 'sell', quantity: 2, priceUsd: 5_000 });
    expect((await rig.store.listPositions(accountId))[0]!.netQuantity).toBe(0);
  });

  it('two concurrent scanners settle each candidate once', async () => {
    const accountId = await newAccount(rig);
    await openTrade(accountId);
    await rig.executor.openTrade({
      accountId,
      actor: USER,
      legs: [leg('buy', 1, EXPIRED)],
      venueFilter: [],
      trade: { label: 'x', strategyName: 'x', underlying: 'BTC', notes: [] },
      newTradeId: nextId('trd'),
      newNoteId: nextId('ptn'),
    });
    const [a, b] = await Promise.all([settle(accountId), settle(accountId)]);
    expect(a.events.length + b.events.length).toBe(1);
    const settled = await db.pool.query(
      `SELECT COUNT(*)::int AS n FROM paper_fills f JOIN paper_orders o ON o.id = f.order_id
       WHERE o.account_id = $1 AND f.source = 'settlement'`,
      [accountId],
    );
    expect(settled.rows[0].n).toBe(1);
  });

  it('serializes settlement against a concurrent order on the same contract', async () => {
    const accountId = await newAccount(rig);
    await rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 1, EXPIRED)], venueFilter: [] });
    await Promise.all([
      settle(accountId),
      rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 1, BTC_CALL)], venueFilter: [] }),
    ]);
    const rows = await rig.store.listPositions(accountId);
    expect(rows.find((r) => r.expiry === EXPIRED.expiry)?.netQuantity).toBe(0);
    expect(rows.find((r) => r.expiry === BTC_CALL.expiry)?.netQuantity).toBe(1);
  });
});

describe('funded close-all', () => {
  it('regenerates legs from a version-stable snapshot and flattens the account', async () => {
    const accountId = await newAccount(rig);
    await rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 2)], venueFilter: [] });
    let interfered = false;
    rig.planner.beforePlan = async () => {
      if (interfered) return;
      interfered = true;
      await rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 1)], venueFilter: [] });
    };
    const result = await rig.executor.closeAllPositions({ accountId, actor: { kind: 'funded', id: 'funded-engine' } });
    expect(result?.fills[0]?.quantity).toBe(3);
    expect((await rig.store.listPositions(accountId))[0]!.netQuantity).toBe(0);
  });
});

describe('margin', () => {
  const quotes: QuoteProvider = {
    getBooks: async () => [],
    getMark: async () => null,
  };

  it('commits only the rejected order on a margin rejection', async () => {
    rig = buildRig(db, { margin: new ApproximationMarginEngine(quotes) });
    const accountId = await newAccount(rig, 1_000);
    const before = await accountRowCounts(db, accountId);
    await expect(
      rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('sell', 5)], venueFilter: [] }),
    ).rejects.toBeInstanceOf(InsufficientMarginError);
    const after = await accountRowCounts(db, accountId);
    expect(after).toEqual({ ...before, orders: before.orders + 1 });
    const status = await db.pool.query(`SELECT status FROM paper_orders WHERE account_id = $1`, [accountId]);
    expect(status.rows).toEqual([{ status: 'rejected' }]);
  });

  it('fails closed on an untimestamped margin input without writing', async () => {
    rig = buildRig(db, { margin: new ApproximationMarginEngine(quotes) });
    const accountId = await newAccount(rig);
    rig.market.spot = { value: 100_000, source: 'fake', asOfMs: null };
    const before = await accountRowCounts(db, accountId);
    await expect(
      rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('sell', 1)], venueFilter: [] }),
    ).rejects.toBeInstanceOf(MarginCheckUnavailableError);
    expect(await accountRowCounts(db, accountId)).toEqual(before);
  });

  it('re-plans when a margin mark goes stale before commit', async () => {
    rig = buildRig(db, { margin: new ApproximationMarginEngine(quotes) });
    const accountId = await newAccount(rig);
    await rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 1)], venueFilter: [] });
    let markCalls = 0;
    rig.market.markInput = async () => {
      markCalls += 1;
      const ageMs = markCalls === 1 ? 120_000 : 0;
      return { value: 1_000, source: 'fake', asOfMs: rig.clock.now().getTime() - ageMs };
    };
    await rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 1)], venueFilter: [] });
    expect(markCalls).toBe(2);
    expect(await rig.transactions.readAccountVersion(accountId)).toBe('2');
  });
});
