import {
  PaperCommitIndeterminateError,
  PaperPersistenceError,
  PostgresPaperAccountTransactions,
  runPaperAtomicPreflight,
} from '@oggregator/db';
import { createIsolatedDatabase, type IsolatedDatabase } from '@oggregator/db/test-support';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyFillToPosition, type Position } from '../book/position.js';
import { fillCashDelta } from '../book/fill.js';
import {
  accountRowCounts,
  BTC_CALL,
  buildRig,
  type ExecutorRig,
  leg,
  newAccount,
  USER,
} from './__fixtures__/harness.js';
import { TradeNotFoundError } from './errors.js';

const SEED = 0x5eed0005;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Positions are folded in float64 but stored as NUMERIC(28,8) / NUMERIC(12,6);
// every committed fold starts from the rounded row, so the replay must too.
function asPersisted(pos: Position): Position {
  const round = (value: number, dp: number) => Number(value.toFixed(dp));
  return {
    ...pos,
    netQuantity: round(pos.netQuantity, 8),
    avgEntryPriceUsd: round(pos.avgEntryPriceUsd, 8),
    realizedPnlUsd: round(pos.realizedPnlUsd, 8),
    avgEntryIv: pos.avgEntryIv === null ? null : round(pos.avgEntryIv, 6),
  };
}

let db: IsolatedDatabase;
let rig: ExecutorRig;

beforeAll(async () => {
  db = await createIsolatedDatabase();
  rig = buildRig(db, { poolMax: 16 });
});

afterAll(async () => {
  await db.drop();
});

describe('property reconciliation from the certified baseline', () => {
  it('rebuilds cash, positions, fees, and realized PnL from versioned fills', async () => {
    const random = mulberry32(SEED);
    const accountId = await newAccount(rig);
    const strikes = [90_000, 100_000, 110_000];
    for (let i = 0; i < 60; i += 1) {
      const strike = strikes[Math.floor(random() * strikes.length)]!;
      const side = random() < 0.5 ? 'buy' : 'sell';
      const quantity = Math.ceil(random() * 5) / 10;
      await rig.executor.placeOrder({
        accountId,
        actor: USER,
        legs: [leg(side, quantity, { ...BTC_CALL, strike })],
        venueFilter: [],
      });
    }

    const fills = await db.pool.query<{
      id: string;
      side: 'buy' | 'sell';
      strike: string;
      quantity: string;
      price_usd: string;
      fees_usd: string;
      iv: string | null;
      filled_at: Date;
    }>(
      `SELECT f.id, f.side, f.strike, f.quantity, f.price_usd, f.fees_usd, f.iv, f.filled_at
       FROM paper_fills f JOIN paper_orders o ON o.id = f.order_id
       WHERE o.account_id = $1
       ORDER BY o.account_state_version, f.leg_index, f.id`,
      [accountId],
    );
    expect(fills.rows).toHaveLength(60);

    const replay = new Map<number, Position>();
    let cash = 1_000_000;
    let fees = 0;
    for (const row of fills.rows) {
      const fill = {
        ...BTC_CALL,
        strike: Number(row.strike),
        side: row.side,
        quantity: Number(row.quantity),
        priceUsd: Number(row.price_usd),
        feesUsd: Number(row.fees_usd),
        iv: row.iv === null ? null : Number(row.iv),
        filledAt: row.filled_at,
      };
      const prior = replay.get(fill.strike) ?? null;
      replay.set(
        fill.strike,
        asPersisted(applyFillToPosition(prior, fill as Parameters<typeof applyFillToPosition>[1])),
      );
      cash += fillCashDelta(fill as Parameters<typeof fillCashDelta>[0]);
      fees += fill.feesUsd;
    }

    expect(await rig.store.sumCashLedger(accountId)).toBeCloseTo(cash, 6);
    const economics = await rig.store.listFillEconomics(accountId);
    expect(economics.reduce((sum, row) => sum + row.feesUsd, 0)).toBeCloseTo(fees, 6);
    for (const row of await rig.store.listPositions(accountId)) {
      const expected = replay.get(row.strike)!;
      expect(row.netQuantity).toBeCloseTo(expected.netQuantity, 8);
      expect(row.realizedPnlUsd).toBeCloseTo(expected.realizedPnlUsd, 4);
      expect(row.avgEntryPriceUsd).toBeCloseTo(expected.avgEntryPriceUsd, 4);
    }

    const unattributed = await db.pool.query(
      `SELECT
         (SELECT COUNT(*) FROM paper_orders WHERE account_id = $1 AND (account_state_version IS NULL OR actor_id IS NULL))
       + (SELECT COUNT(*) FROM paper_cash_ledger WHERE account_id = $1 AND (account_state_version IS NULL OR actor_id IS NULL OR ref_id IS NULL))
         AS n`,
      [accountId],
    );
    expect(Number(unattributed.rows[0].n)).toBe(0);
    const versions = await db.pool.query(
      `SELECT array_agg(account_state_version ORDER BY account_state_version)::text AS v
       FROM paper_orders WHERE account_id = $1`,
      [accountId],
    );
    expect(versions.rows[0].v).toBe(`{${Array.from({ length: 60 }, (_, i) => i + 1).join(',')}}`);
    expect((await runPaperAtomicPreflight(db.pool)).ok).toBe(true);
  });
});

describe('contention budgets', () => {
  it('32 same-account commands finish without lost updates or deadlocks', async () => {
    const accountId = await newAccount(rig);
    const settled = await Promise.allSettled(
      Array.from({ length: 32 }, (_, i) =>
        rig.executor.placeOrder({
          accountId,
          actor: USER,
          legs: [leg(i % 2 === 0 ? 'buy' : 'sell', 0.1)],
          venueFilter: [],
        }),
      ),
    );
    const rejected = settled.filter((r) => r.status === 'rejected');
    expect(rejected).toEqual([]);
    expect(await rig.transactions.readAccountVersion(accountId)).toBe('32');
    expect(await accountRowCounts(db, accountId)).toMatchObject({ orders: 32, fills: 32, cash: 33 });
  });

  it('32 accounts run in parallel in under half the summed serial time', async () => {
    const accounts = await Promise.all(Array.from({ length: 32 }, () => newAccount(rig)));
    const one = (accountId: string) =>
      rig.executor.placeOrder({ accountId, actor: USER, legs: [leg('buy', 0.1)], venueFilter: [] });

    const serialStart = performance.now();
    for (const accountId of accounts) await one(accountId);
    const serialMs = performance.now() - serialStart;

    const parallelStart = performance.now();
    await Promise.all(accounts.map(one));
    const parallelMs = performance.now() - parallelStart;

    console.info(`[EV-SIM-005] 32-account serial ${serialMs.toFixed(1)}ms parallel ${parallelMs.toFixed(1)}ms`);
    expect(parallelMs).toBeLessThan(serialMs / 2);
    const locks = await db.pool.query(
      `SELECT COUNT(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' OR (locktype = 'relation' AND mode = 'AccessExclusiveLock' AND relation = 'paper_accounts'::regclass)`,
    );
    expect(locks.rows[0].n).toBe(0);
  });
});

describe('tenant isolation', () => {
  it('cannot act on another account trade through any command', async () => {
    const owner = await newAccount(rig);
    const intruder = await newAccount(rig);
    const opened = await rig.executor.openTrade({
      accountId: owner,
      actor: USER,
      legs: [leg('buy', 1)],
      venueFilter: [],
      trade: { label: 'mine', strategyName: 'mine', underlying: 'BTC', notes: [] },
      newTradeId: () => `trd_iso_${Date.now()}`,
      newNoteId: () => `ptn_iso_${Date.now()}`,
    });
    const before = await accountRowCounts(db, owner);
    await expect(
      rig.executor.adjustTrade({ accountId: intruder, actor: USER, tradeId: opened.trade.id, intent: 'close', fraction: 1 }),
    ).rejects.toBeInstanceOf(TradeNotFoundError);
    await expect(
      rig.executor.addNote({
        accountId: intruder,
        actor: USER,
        tradeId: opened.trade.id,
        noteId: 'ptn_x',
        note: { kind: 'note', content: 'x', tags: [] },
      }),
    ).rejects.toBeInstanceOf(TradeNotFoundError);
    expect(await accountRowCounts(db, owner)).toEqual(before);
    expect(await accountRowCounts(db, intruder)).toMatchObject({ orders: 0, trades: 0, notes: 0 });
  });
});

describe('connection termination around COMMIT', () => {
  // Wraps a pool so the transaction's own backend is terminated at a chosen point.
  function crashingPool(pool: Pool, admin: Pool, point: 'before_commit' | 'at_commit' | 'after_commit'): Pool {
    const connect = pool.connect.bind(pool);
    const wrapped = Object.create(pool) as Pool;
    (wrapped as { connect: () => Promise<PoolClient> }).connect = async () => {
      const client = await connect();
      const pid = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      let writes = 0;
      (client as unknown as { query: (...args: unknown[]) => Promise<unknown> }).query = async (
        ...args: unknown[]
      ) => {
        const sql = typeof args[0] === 'string' ? args[0] : '';
        if (sql.startsWith('INSERT')) writes += 1;
        if (point === 'before_commit' && sql.startsWith('UPDATE paper_accounts')) {
          await admin.query('SELECT pg_terminate_backend($1)', [pid]);
        }
        if (point === 'at_commit' && sql === 'COMMIT') {
          await admin.query('SELECT pg_terminate_backend($1)', [pid]);
        }
        const result = await query(...args);
        if (point === 'after_commit' && sql === 'COMMIT' && writes > 0) {
          await admin.query('SELECT pg_terminate_backend($1)', [pid]);
        }
        return result;
      };
      return client;
    };
    return wrapped;
  }

  it.each(['before_commit', 'at_commit', 'after_commit'] as const)(
    'leaves a complete outcome or nothing when the backend dies %s',
    async (point) => {
      const accountId = await newAccount(rig);
      const before = await accountRowCounts(db, accountId);
      const admin = db.newPool(1);
      const crashing = new PostgresPaperAccountTransactions(crashingPool(db.newPool(2), admin, point));
      let error: unknown = null;
      try {
        await crashing.withAccountTransaction(
          { accountId, expectedVersion: 'any', actor: USER },
          async (tx) => {
            await tx.insertActivity({ tradeId: null, kind: 'crash_probe', summary: 'x', payload: {}, ts: new Date() });
            await tx.insertActivity({ tradeId: null, kind: 'crash_probe', summary: 'y', payload: {}, ts: new Date() });
          },
        );
      } catch (err) {
        error = err;
      }
      const after = await accountRowCounts(db, accountId);
      const version = await rig.transactions.readAccountVersion(accountId);
      if (point === 'after_commit') {
        expect(error).toBeNull();
        expect(after.activity).toBe(before.activity + 2);
        expect(version).toBe('1');
      } else {
        expect(error).toBeInstanceOf(
          point === 'at_commit' ? PaperCommitIndeterminateError : PaperPersistenceError,
        );
        expect(after).toEqual(before);
        expect(version).toBe('0');
      }
      expect((await runPaperAtomicPreflight(db.pool)).ok).toBe(true);
    },
  );
});
