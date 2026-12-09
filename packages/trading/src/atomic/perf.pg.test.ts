import { PostgresPaperAccountTransactions, PostgresPaperTradingStore } from '@oggregator/db';
import { createIsolatedDatabase, type IsolatedDatabase } from '@oggregator/db/test-support';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExecutionMarketGateway } from './market-input.js';
import { FakeMarket, FakePlanner, leg, MutableClock, T0, USER } from './__fixtures__/harness.js';
import { AtomicPaperExecutor } from './paper-executor.js';

// Opt-in: PAPER_ATOMIC_PERF=1 pnpm --filter @oggregator/trading test:pg
const enabled = process.env['PAPER_ATOMIC_PERF'] === '1';

function timedPool(pool: Pool, samples: number[]): Pool {
  const connect = pool.connect.bind(pool);
  const instrumented = new WeakSet<PoolClient>();
  const wrapped = Object.create(pool) as Pool;
  (wrapped as { connect: () => Promise<PoolClient> }).connect = async () => {
    const client = await connect();
    if (instrumented.has(client)) return client;
    instrumented.add(client);
    const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
    let began = 0;
    (client as unknown as { query: (...args: unknown[]) => Promise<unknown> }).query = async (
      ...args: unknown[]
    ) => {
      const sql = typeof args[0] === 'string' ? args[0] : '';
      if (sql.startsWith('BEGIN')) began = performance.now();
      const result = await query(...args);
      if (sql === 'COMMIT' && began > 0) {
        samples.push(performance.now() - began);
        began = 0;
      }
      if (sql === 'ROLLBACK') began = 0;
      return result;
    };
    return client;
  };
  return wrapped;
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

describe.runIf(enabled)('S0.5 performance budget (EV-SIM-005)', () => {
  let db: IsolatedDatabase;

  beforeAll(async () => {
    db = await createIsolatedDatabase({ poolMax: 16 });
  });

  afterAll(async () => {
    await db.drop();
  });

  it('keeps BEGIN..COMMIT p95 <= 75ms and p99 <= 150ms over 3 warm runs of 1,000 transitions', async () => {
    const pool = db.newPool(16);
    const samples: number[] = [];
    const clock = new MutableClock();
    const executor = new AtomicPaperExecutor({
      transactions: new PostgresPaperAccountTransactions(timedPool(pool, samples)),
      reads: new PostgresPaperTradingStore(pool),
      fillEngine: new FakePlanner(clock),
      market: new FakeMarket(clock) as unknown as ExecutionMarketGateway,
      margin: null,
      clock,
    });
    const accounts = Array.from({ length: 16 }, (_, i) => `acct_perf_${i}`);
    for (const id of accounts) {
      await executor.initializeAccount({
        id,
        label: id,
        initialCashUsd: 10_000_000,
        createdAt: T0,
        actor: { kind: 'system', id: 'perf' },
      });
    }

    const runs: Array<{ p50: number; p95: number; p99: number; wallMs: number }> = [];
    for (let run = 0; run < 4; run += 1) {
      samples.length = 0;
      const started = performance.now();
      let next = 0;
      await Promise.all(
        accounts.map(async (accountId) => {
          while (next < 1_000) {
            next += 1;
            await executor.placeOrder({
              accountId,
              actor: USER,
              legs: [leg(next % 2 === 0 ? 'buy' : 'sell', 0.1)],
              venueFilter: [],
            });
          }
        }),
      );
      const wallMs = performance.now() - started;
      if (run === 0) continue;
      expect(samples).toHaveLength(1_000);
      const sorted = [...samples].sort((a, b) => a - b);
      runs.push({
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
        p99: percentile(sorted, 99),
        wallMs,
      });
    }

    const indexBytes = await db.pool.query<{ new_indexes: string; ledger_total: string }>(
      `SELECT (pg_relation_size('paper_cash_ledger_fill_ref_uidx') + pg_relation_size('paper_cash_ledger_init_uidx'))::text AS new_indexes,
              pg_total_relation_size('paper_cash_ledger')::text AS ledger_total`,
    );
    const version = await db.pool.query<{ server_version: string }>('SHOW server_version');
    console.info(
      `[EV-SIM-005] postgres=${version.rows[0]!.server_version} pool=16 runs=${JSON.stringify(
        runs.map((r) =>
          Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v.toFixed(2))])),
        ),
      )} newIndexBytes=${indexBytes.rows[0]!.new_indexes} ledgerTotalBytes=${indexBytes.rows[0]!.ledger_total}`,
    );
    for (const run of runs) {
      expect(run.p95).toBeLessThanOrEqual(75);
      expect(run.p99).toBeLessThanOrEqual(150);
    }
    const newIndexBytes = Number(indexBytes.rows[0]!.new_indexes);
    const existingLedgerBytes = Number(indexBytes.rows[0]!.ledger_total) - newIndexBytes;
    // CR-SIM-008 bounds small-table overhead where fixed B-tree pages dominate the ratio.
    expect(newIndexBytes).toBeLessThanOrEqual(Math.max(512 * 1_024, existingLedgerBytes * 0.25));
  }, 600_000);
});
