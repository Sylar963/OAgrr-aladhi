import type { Pool } from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { runPaperAtomicPreflight } from './paper-atomic-preflight.js';
import { PostgresPaperTradingStore } from './paper-trading-store.js';
import {
  applyMigrationFile,
  applyRollbackFile,
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './test-support/pg-harness.js';

const MIGRATION = '0044_paper_atomic_execution.sql';
const T0 = new Date('2026-10-01T00:00:00Z');

const dbs: IsolatedDatabase[] = [];
afterEach(async () => {
  await Promise.all(dbs.splice(0).map((db) => db.drop()));
});

async function priorSchema(): Promise<IsolatedDatabase> {
  const db = await createIsolatedDatabase({ migrate: { before: MIGRATION } });
  dbs.push(db);
  return db;
}

async function seedLegacy(pool: Pool): Promise<void> {
  for (const id of ['acct_a', 'acct_b']) {
    await pool.query(
      `INSERT INTO paper_accounts (id, label, initial_cash_usd, created_at) VALUES ($1, $1, 100000, $2)`,
      [id, T0],
    );
    await pool.query(
      `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ref_id, ts) VALUES ($1, 100000, 'init', NULL, $2)`,
      [id, T0],
    );
  }
  await pool.query(
    `INSERT INTO paper_orders (id, client_order_id, account_id, mode, kind, status, legs, submitted_at, filled_at, total_debit_usd)
     VALUES ('ord_1', 'c1', 'acct_a', 'paper', 'market', 'filled', '[]', $1, $1, 1003)`,
    [T0],
  );
  await pool.query(
    `INSERT INTO paper_fills (id, order_id, leg_index, venue, side, option_right, underlying, expiry, strike,
                              quantity, requested_quantity, price_usd, fees_usd, source, filled_at)
     VALUES ('fil_1', 'ord_1', 0, 'deribit', 'buy', 'call', 'BTC', '2026-12-25', 100000, 0.5, 0.5, 2000, 3, 'paper', $1)`,
    [T0],
  );
  await pool.query(
    `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ref_id, ts) VALUES ('acct_a', -1003, 'fill', 'fil_1', $1)`,
    [T0],
  );
  await pool.query(
    `INSERT INTO paper_positions (account_id, underlying, expiry, strike, option_right, net_quantity,
                                  avg_entry_price_usd, realized_pnl_usd, opened_at, last_fill_at)
     VALUES ('acct_a', 'BTC', '2026-12-25', 100000, 'call', 0.5, 2000, 0, $1, $1)`,
    [T0],
  );
}

const ANOMALIES: Array<{ id: string; inject: string }> = [
  {
    id: 'duplicate_init',
    inject: `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ref_id, ts) VALUES ('acct_b', 1, 'init', NULL, now())`,
  },
  {
    id: 'missing_init',
    inject: `INSERT INTO paper_accounts (id, label, initial_cash_usd) VALUES ('acct_c', 'c', 1)`,
  },
  {
    id: 'duplicate_fill_ref',
    inject: `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ref_id, ts) VALUES ('acct_a', -1003, 'fill', 'fil_1', now())`,
  },
  {
    id: 'null_fill_ref',
    inject: `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ref_id, ts) VALUES ('acct_a', 0, 'fill', NULL, now())`,
  },
  {
    id: 'orphan_fill_ref',
    inject: `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ref_id, ts) VALUES ('acct_a', 0, 'fill', 'fil_ghost', now())`,
  },
  {
    id: 'cross_account_fill_ref',
    inject: `UPDATE paper_cash_ledger SET account_id = 'acct_b' WHERE ref_id = 'fil_1'`,
  },
  {
    id: 'fill_missing_cash',
    inject: `DELETE FROM paper_cash_ledger WHERE ref_id = 'fil_1'`,
  },
  {
    id: 'fill_cash_mismatch',
    inject: `UPDATE paper_cash_ledger SET delta_usd = -1000 WHERE ref_id = 'fil_1'`,
  },
  {
    id: 'net_quantity_mismatch',
    inject: `UPDATE paper_positions SET net_quantity = 0.4 WHERE account_id = 'acct_a'`,
  },
];

describe('0044 preflight and forward migration', () => {
  it('migrates a clean legacy fixture without changing any row count', async () => {
    const db = await priorSchema();
    await seedLegacy(db.pool);
    const before = await runPaperAtomicPreflight(db.pool);
    expect(before.ok).toBe(true);

    await applyMigrationFile(db.pool, MIGRATION);

    const after = await runPaperAtomicPreflight(db.pool);
    expect(after.rowCounts).toEqual(before.rowCounts);
    expect(after.cashTotalUsd).toBe(before.cashTotalUsd);
    const versions = await db.pool.query('SELECT id, state_version::text FROM paper_accounts ORDER BY id');
    expect(versions.rows).toEqual([
      { id: 'acct_a', state_version: '0' },
      { id: 'acct_b', state_version: '0' },
    ]);
  });

  it.each(ANOMALIES)('$id blocks the migration and is reported by preflight', async ({ id, inject }) => {
    const db = await priorSchema();
    await seedLegacy(db.pool);
    await db.pool.query(inject);

    const report = await runPaperAtomicPreflight(db.pool);
    expect(report.ok).toBe(false);
    expect(report.anomalies[id]).toBeGreaterThan(0);

    await expect(applyMigrationFile(db.pool, MIGRATION)).rejects.toThrow(
      new RegExp(`paper atomic preflight failed:.*${id}=`),
    );
    const column = await db.pool.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'paper_accounts' AND column_name = 'state_version'`,
    );
    expect(column.rowCount).toBe(0);
  });
});

describe('0044 constraints', () => {
  async function migrated(): Promise<IsolatedDatabase> {
    const db = await priorSchema();
    await seedLegacy(db.pool);
    await applyMigrationFile(db.pool, MIGRATION);
    return db;
  }

  it('rejects a second init row and a duplicate or null fill cash reference', async () => {
    const db = await migrated();
    await expect(
      db.pool.query(
        `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ts) VALUES ('acct_a', 1, 'init', now())`,
      ),
    ).rejects.toThrow(/paper_cash_ledger_init_uidx/);
    await expect(
      db.pool.query(
        `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ref_id, ts) VALUES ('acct_a', 1, 'fill', 'fil_1', now())`,
      ),
    ).rejects.toThrow(/paper_cash_ledger_fill_ref_uidx/);
    await expect(
      db.pool.query(
        `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ts) VALUES ('acct_a', 1, 'fill', now())`,
      ),
    ).rejects.toThrow(/paper_cash_ledger_fill_ref_check/);
  });

  it('requires complete actor attribution on versioned rows', async () => {
    const db = await migrated();
    await expect(
      db.pool.query(
        `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ref_id, ts, account_state_version)
         VALUES ('acct_a', 1, 'adjustment', 'x', now(), 1)`,
      ),
    ).rejects.toThrow(/paper_cash_ledger_audit_check/);
    await expect(
      db.pool.query(
        `INSERT INTO paper_cash_ledger (account_id, delta_usd, reason, ref_id, ts, account_state_version, actor_kind, actor_id)
         VALUES ('acct_a', 1, 'adjustment', NULL, now(), 1, 'user', 'u1')`,
      ),
    ).rejects.toThrow(/paper_cash_ledger_audit_check/);
    await expect(
      db.pool.query(
        `INSERT INTO paper_trade_activity (account_id, kind, summary, ts, account_state_version, actor_kind, actor_id)
         VALUES ('acct_a', 'k', 's', now(), 1, 'robot', 'r')`,
      ),
    ).rejects.toThrow(/paper_trade_activity_audit_check/);
  });

  it('keeps legacy Paper reads working on the migrated schema', async () => {
    const db = await migrated();
    const store = new PostgresPaperTradingStore(db.newPool(2));
    expect(await store.getAccount('acct_a')).toMatchObject({ id: 'acct_a' });
    expect(await store.listPositions('acct_a')).toHaveLength(1);
    expect(await store.listFills('acct_a', 10)).toHaveLength(1);
    expect(await store.listOrders('acct_a', 10)).toHaveLength(1);
    expect(await store.sumCashLedger('acct_a')).toBeCloseTo(98_997, 6);
    expect(await store.listFillEconomics('acct_a')).toHaveLength(1);
  });
});

describe('0044 rollback', () => {
  it('restores the prior schema before first atomic use', async () => {
    const db = await priorSchema();
    await seedLegacy(db.pool);
    const before = await runPaperAtomicPreflight(db.pool);
    await applyMigrationFile(db.pool, MIGRATION);
    await applyRollbackFile(db.pool, MIGRATION);

    const columns = await db.pool.query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE column_name IN ('state_version', 'account_state_version', 'actor_kind', 'actor_id')
          OR (table_name = 'paper_fills' AND column_name = 'iv')`,
    );
    expect(columns.rows).toEqual([]);
    expect((await runPaperAtomicPreflight(db.pool)).rowCounts).toEqual(before.rowCounts);
    const applied = await db.pool.query('SELECT 1 FROM schema_migrations WHERE version = $1', [
      MIGRATION,
    ]);
    expect(applied.rowCount).toBe(0);
  });

  it('refuses rollback after an atomic write', async () => {
    const db = await priorSchema();
    await seedLegacy(db.pool);
    await applyMigrationFile(db.pool, MIGRATION);
    await db.pool.query(`UPDATE paper_accounts SET state_version = 1 WHERE id = 'acct_a'`);
    await expect(applyRollbackFile(db.pool, MIGRATION)).rejects.toThrow(/rollback refused/);
  });
});
