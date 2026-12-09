import { createIsolatedDatabase, type IsolatedDatabase } from '@oggregator/db/test-support';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresOrderRepository } from '../adapters/postgres-order-repository.js';
import { PostgresPositionRepository } from '../adapters/postgres-position-repository.js';
import { OrderPlacementService } from '../desk/place-order.js';
import { buildRig, type ExecutorRig, leg, newAccount, T0, USER } from './__fixtures__/harness.js';

// Ordered fixture: opens, adds, partial closes, a flip through zero, and a
// second instrument. Prices are deterministic so both writers see equal fills.
const COMMANDS = [
  [leg('buy', 1.0)],
  [leg('buy', 0.5)],
  [leg('sell', 0.7)],
  [leg('sell', 1.3)],
  [leg('sell', 0.2, { underlying: 'BTC', expiry: '2026-12-25', strike: 90_000, optionRight: 'put' })],
  [leg('buy', 0.5), leg('buy', 0.2, { underlying: 'BTC', expiry: '2026-12-25', strike: 90_000, optionRight: 'put' })],
];

let db: IsolatedDatabase;
let rig: ExecutorRig;

beforeAll(async () => {
  db = await createIsolatedDatabase();
  rig = buildRig(db);
});

afterAll(async () => {
  await db.drop();
});

async function canonical(accountId: string) {
  const orders = await db.pool.query(
    `SELECT status, legs, total_debit_usd::text AS debit FROM paper_orders
     WHERE account_id = $1 ORDER BY submitted_at, id`,
    [accountId],
  );
  const fills = await db.pool.query(
    `SELECT f.leg_index, f.side, f.option_right, f.strike::text, f.quantity::text, f.price_usd::text,
            f.fees_usd::text, f.source
     FROM paper_fills f JOIN paper_orders o ON o.id = f.order_id
     WHERE o.account_id = $1 ORDER BY o.submitted_at, o.id, f.leg_index`,
    [accountId],
  );
  const cash = await db.pool.query(
    `SELECT reason, delta_usd::text AS delta FROM paper_cash_ledger WHERE account_id = $1 ORDER BY id`,
    [accountId],
  );
  const positions = await db.pool.query(
    `SELECT underlying, expiry::text, strike::text, option_right, net_quantity::text,
            avg_entry_price_usd::text, realized_pnl_usd::text, avg_entry_iv::text
     FROM paper_positions WHERE account_id = $1 ORDER BY underlying, expiry, strike, option_right`,
    [accountId],
  );
  return {
    orders: orders.rows.map((row) => ({
      ...row,
      legs: (row.legs as Array<Record<string, unknown>>).map(({ index, ...rest }) => ({ index, ...rest })),
    })),
    fills: fills.rows,
    cash: cash.rows,
    positions: positions.rows,
  };
}

describe('legacy versus atomic shadow comparison (direct orders)', () => {
  it('produces identical orders, fills, cash, and positions for the ordered fixture', async () => {
    const atomicAccount = await newAccount(rig, 100_000);
    const legacyAccount = `acct_legacy_${process.pid}`;
    await rig.store.ensureAccount({ id: legacyAccount, label: 'legacy', initialCashUsd: 100_000, createdAt: T0 });

    const legacy = new OrderPlacementService(
      new PostgresOrderRepository(rig.store),
      new PostgresPositionRepository(rig.store),
      { executeOrder: async (order, venues) => (await rig.planner.planOrder(order, venues)).map((p) => p.fill) },
      rig.clock,
    );

    for (const legs of COMMANDS) {
      await legacy.place({ accountId: legacyAccount, legs, venueFilter: [] });
      rig.clock.advance(1_000);
      await rig.executor.placeOrder({ accountId: atomicAccount, actor: USER, legs, venueFilter: [] });
      rig.clock.advance(1_000);
    }

    const legacyView = await canonical(legacyAccount);
    const atomicView = await canonical(atomicAccount);
    expect(atomicView.orders).toEqual(legacyView.orders);
    expect(atomicView.fills).toEqual(legacyView.fills);
    expect(atomicView.cash).toEqual(legacyView.cash);
    expect(atomicView.positions).toEqual(legacyView.positions);
  });
});
