import { expect, it } from 'vitest';
import {
  PostgresExchangePortfolioLedgerStore,
  type PersistedExchangeTrade,
} from './exchange-portfolio-ledger-store.js';
import { applyRollbackFile, createIsolatedDatabase } from './test-support/pg-harness.js';

const trade: PersistedExchangeTrade = {
  tradeId: 'a',
  orderId: null,
  groupId: null,
  instrumentName: 'test',
  underlying: 'BTC',
  expiry: '2027-01-01',
  strike: 1000,
  optionRight: 'call',
  direction: 'buy',
  amount: 2,
  priceUsd: 25,
  feeUsd: null,
  realizedPnlUsd: null,
  liquidityRole: null,
  timestampMs: Date.parse('2026-10-01T23:59:59Z'),
};

it('matches raw accounting across backfill, retries, corrections, concurrent sync and rollback', async () => {
  const db = await createIsolatedDatabase({ migrate: { before: '0046' } });
  try {
    const raw = new PostgresExchangePortfolioLedgerStore(() => db.pool);
    const fast = new PostgresExchangePortfolioLedgerStore(() => db.pool, 'read');
    const sync = (trades: PersistedExchangeTrade[]) =>
      fast.upsertTrades('a', 'thalex', trades, new Date(12345));
    const verify = async () => {
      for (const asset of [undefined, 'BTC', 'ETH', 'missing']) {
        expect(await fast.loadTradeSummary('a', 'thalex', asset)).toEqual(
          await raw.loadTradeSummary('a', 'thalex', asset),
        );
      }
    };
    await raw.upsertTrades(
      'a',
      'thalex',
      [
        trade,
        {
          ...trade,
          tradeId: 'b',
          direction: 'sell',
          underlying: 'ETH',
          timestampMs: trade.timestampMs + 1000,
          feeUsd: 0,
        },
      ],
      new Date(1),
    );
    await db.applyMigrations();
    await verify();
    await db.pool.query("SELECT exchange_refresh_trade_days('a','thalex',1)");
    await verify();
    await sync([]);
    await verify();
    expect((await db.pool.query('SELECT * FROM exchange_trade_daily')).rowCount).toBe(2);
    await sync([trade, trade]);
    await sync([{ ...trade, feeUsd: 0.25, realizedPnlUsd: -5 }]);
    await verify();
    await Promise.all([sync([{ ...trade, tradeId: 'c' }]), sync([{ ...trade, tradeId: 'd' }])]);
    await verify();
    await db.pool.query(
      "UPDATE exchange_portfolio_trades SET underlying='ETH', traded_at=traded_at+interval '2 days' WHERE trade_id='a'",
    );
    await verify();
    await sync([]);
    await verify();
    await db.pool.query("DELETE FROM exchange_portfolio_trades WHERE underlying='ETH'");
    await verify();
    await sync([]);
    await verify();
    expect((await db.pool.query('SELECT * FROM exchange_trade_dirty_days')).rowCount).toBe(0);
    expect((await db.pool.query('SELECT * FROM exchange_trade_daily')).rowCount).toBe(1);
    const many = Array.from({length: 501}, (_, i) => ({...trade, tradeId: String(i)}));
    await sync([...many, {...trade, tradeId:'500', feeUsd: 4}]);
    expect(await fast.loadTradeSummary('a','thalex')).toMatchObject({tradeCount:503,knownFeesUsd:4});
    await verify();
    await applyRollbackFile(db.pool, '0046_exchange_trade_daily.sql');
    expect((await raw.loadTradeSummary('a', 'thalex')).tradeCount).toBe(503);
  } finally {
    await db.drop();
  }
});
