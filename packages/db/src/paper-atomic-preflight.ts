import type { Pool } from 'pg';

export interface PreflightCheck {
  id: string;
  sql: string;
}

// Mirrors the guard at the top of migrations/0044_paper_atomic_execution.sql.
export const PAPER_ATOMIC_PREFLIGHT_CHECKS: readonly PreflightCheck[] = [
  {
    id: 'duplicate_init',
    sql: `SELECT COUNT(*) FROM (
            SELECT account_id FROM paper_cash_ledger WHERE reason = 'init'
            GROUP BY account_id HAVING COUNT(*) > 1) d`,
  },
  {
    id: 'missing_init',
    sql: `SELECT COUNT(*) FROM paper_accounts a WHERE NOT EXISTS (
            SELECT 1 FROM paper_cash_ledger c WHERE c.account_id = a.id AND c.reason = 'init')`,
  },
  {
    id: 'duplicate_fill_ref',
    sql: `SELECT COUNT(*) FROM (
            SELECT account_id, ref_id FROM paper_cash_ledger
            WHERE reason = 'fill' AND ref_id IS NOT NULL
            GROUP BY account_id, ref_id HAVING COUNT(*) > 1) d`,
  },
  {
    id: 'null_fill_ref',
    sql: `SELECT COUNT(*) FROM paper_cash_ledger WHERE reason = 'fill' AND ref_id IS NULL`,
  },
  {
    id: 'orphan_fill_ref',
    sql: `SELECT COUNT(*) FROM paper_cash_ledger c
          WHERE c.reason = 'fill' AND c.ref_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM paper_fills f WHERE f.id = c.ref_id)`,
  },
  {
    id: 'cross_account_fill_ref',
    sql: `SELECT COUNT(*) FROM paper_cash_ledger c
          JOIN paper_fills f ON f.id = c.ref_id
          JOIN paper_orders o ON o.id = f.order_id
          WHERE c.reason = 'fill' AND o.account_id <> c.account_id`,
  },
  {
    id: 'fill_missing_cash',
    sql: `SELECT COUNT(*) FROM paper_fills f WHERE NOT EXISTS (
            SELECT 1 FROM paper_cash_ledger c WHERE c.reason = 'fill' AND c.ref_id = f.id)`,
  },
  {
    id: 'fill_cash_mismatch',
    sql: `SELECT COUNT(*) FROM paper_cash_ledger c
          JOIN paper_fills f ON f.id = c.ref_id
          WHERE c.reason = 'fill'
            AND abs(c.delta_usd - ((CASE WHEN f.side = 'buy' THEN -1 ELSE 1 END)
                                   * f.price_usd * f.quantity - f.fees_usd)) > 0.000001`,
  },
  {
    id: 'net_quantity_mismatch',
    sql: `SELECT COUNT(*) FROM paper_positions p
          FULL OUTER JOIN (
            SELECT o.account_id, f.underlying, f.expiry, f.strike, f.option_right,
                   SUM(CASE WHEN f.side = 'buy' THEN f.quantity ELSE -f.quantity END) AS net
            FROM paper_fills f JOIN paper_orders o ON o.id = f.order_id
            GROUP BY o.account_id, f.underlying, f.expiry, f.strike, f.option_right
          ) r
            ON r.account_id = p.account_id AND r.underlying = p.underlying
           AND r.expiry = p.expiry AND r.strike = p.strike AND r.option_right = p.option_right
          WHERE abs(COALESCE(p.net_quantity, 0) - COALESCE(r.net, 0)) > 0.0000001`,
  },
];

export const PAPER_TABLES = [
  'paper_accounts',
  'paper_orders',
  'paper_fills',
  'paper_positions',
  'paper_cash_ledger',
  'paper_trades',
  'paper_trade_orders',
  'paper_trade_positions',
  'paper_trade_notes',
  'paper_trade_activity',
] as const;

export interface PaperAtomicPreflightReport {
  ok: boolean;
  anomalies: Record<string, number>;
  rowCounts: Record<(typeof PAPER_TABLES)[number], number>;
  cashTotalUsd: string;
}

export async function runPaperAtomicPreflight(pool: Pool): Promise<PaperAtomicPreflightReport> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const anomalies: Record<string, number> = {};
    for (const check of PAPER_ATOMIC_PREFLIGHT_CHECKS) {
      const result = await client.query<{ count: string }>(check.sql);
      anomalies[check.id] = Number(result.rows[0]?.count ?? '0');
    }
    const rowCounts = {} as PaperAtomicPreflightReport['rowCounts'];
    for (const table of PAPER_TABLES) {
      const result = await client.query<{ count: string }>(`SELECT COUNT(*) FROM ${table}`);
      rowCounts[table] = Number(result.rows[0]?.count ?? '0');
    }
    const cash = await client.query<{ total: string | null }>(
      'SELECT SUM(delta_usd)::text AS total FROM paper_cash_ledger',
    );
    await client.query('COMMIT');
    return {
      ok: Object.values(anomalies).every((count) => count === 0),
      anomalies,
      rowCounts,
      cashTotalUsd: cash.rows[0]?.total ?? '0',
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
