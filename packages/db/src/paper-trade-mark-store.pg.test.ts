import { afterAll, beforeAll, expect, it } from 'vitest';
import { PostgresPaperAccountTransactions } from './paper-account-transaction.js';
import {
  PostgresPaperTradeMarkStore,
  type PersistedPaperTradeMark,
} from './paper-trade-mark-store.js';
import { createIsolatedDatabase, type IsolatedDatabase } from './test-support/pg-harness.js';

let db: IsolatedDatabase;
let store: PostgresPaperTradeMarkStore;

beforeAll(async () => {
  db = await createIsolatedDatabase();
  store = new PostgresPaperTradeMarkStore(() => db.newPool(1));
});

afterAll(async () => {
  await store?.dispose();
  await db?.drop();
});

it('persists trade-follow samples beside the atomic account schema without changing economics', async () => {
  const transactions = new PostgresPaperAccountTransactions(db.pool);
  await transactions.initializeAccount({
    id: 'acct_follow',
    label: 'Follow integration',
    initialCashUsd: 100_000,
    createdAt: new Date('2026-12-09T00:00:00Z'),
    actor: { kind: 'auth', id: 'usr_follow' },
  });
  const mark: PersistedPaperTradeMark = {
    tradeId: 'trd_follow',
    ts: new Date('2026-12-09T00:10:00Z'),
    underlying: 'BTC',
    underlyingPriceUsd: 100_000,
    legs: [
      {
        expiry: '2026-12-25',
        strike: 100_000,
        optionRight: 'put',
        netQuantity: -0.5,
        venue: 'deribit',
        markUsd: 2000,
        bidUsd: 1990,
        askUsd: 2010,
        closeFeeUsd: 3,
      },
    ],
  };
  await store.writeMany([mark, { ...mark, tradeId: 'trd_other' }]);
  await store.writeMany([mark]);
  expect(await store.loadForTrade(mark.tradeId)).toEqual([mark]);
  expect(await store.loadForTrade('trd_missing')).toEqual([]);
  expect(await transactions.readAccountVersion('acct_follow')).toBe('0');
  const cash = await db.pool.query(
    "SELECT SUM(delta_usd)::text AS total, COUNT(*)::int AS rows FROM paper_cash_ledger WHERE account_id = 'acct_follow'",
  );
  expect(cash.rows).toEqual([{ total: '100000.00000000', rows: 1 }]);
});
