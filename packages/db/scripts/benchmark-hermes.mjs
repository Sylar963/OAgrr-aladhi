import { performance } from 'node:perf_hooks';
import { createIsolatedDatabase } from '../dist/test-support/pg-harness.js';
import { PostgresExchangePortfolioLedgerStore } from '../dist/exchange-portfolio-ledger-store.js';

const sync = process.argv.includes('--sync');
const writes = process.argv.includes('--writes');
const daily = process.argv.includes('--daily');
const db = await createIsolatedDatabase({ poolMax: 10, migrate: { before: '0046' } });
const optimized = new PostgresExchangePortfolioLedgerStore(() => db.pool, 'read');
const store = new PostgresExchangePortfolioLedgerStore(() => db.pool);
async function sample(read, concurrency, count) {
  const ms = [];
  await read();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let i = 0; i < count / concurrency; i++) {
        const start = performance.now();
        await read();
        ms.push(performance.now() - start);
      }
    }),
  );
  ms.sort((a, b) => a - b);
  return [0.5, 0.95].map((q) => Number(ms[Math.ceil(q * ms.length) - 1].toFixed(2)));
}
try {
  await db.pool.query(
    "INSERT INTO exchange_portfolio_sync(account_id,venue,trades_synced_at) VALUES ('bench','thalex',now())",
  );
  if (sync) {
    const trades = Array.from({ length: 10000 }, (_, i) => ({
      tradeId: String(i),
      orderId: null,
      groupId: null,
      instrumentName: 'test',
      underlying: i % 10 ? 'BTC' : 'ETH',
      expiry: '2027-01-01',
      strike: 1000,
      optionRight: 'call',
      direction: i % 2 ? 'buy' : 'sell',
      amount: 2,
      priceUsd: 25,
      feeUsd: i % 3 ? 0.125 : null,
      realizedPnlUsd: i % 7 ? null : -1,
      liquidityRole: null,
      timestampMs: Date.UTC(2026, 0, 1) + i * 60000,
    }));
    for (const migrated of [false, true]) {
      if (migrated) await db.applyMigrations();
      const writer = migrated ? optimized : store;
      for (let i = 0; i < 4; i++) {
        const account = 'sync' + i;
        const start = performance.now();
        await writer.upsertTrades(account, 'thalex', trades, new Date());
        const replay = performance.now();
        await writer.upsertTrades(account, 'thalex', trades, new Date());
        const end = performance.now();
        const raw = await store.loadTradeSummary(account, 'thalex');
        const result = await writer.loadTradeSummary(account, 'thalex');
        if (raw.tradeCount !== trades.length || JSON.stringify(raw) !== JSON.stringify(result))
          throw new Error('Ledger mismatch after replay');
        console.log({
          migrated,
          insertMs: Math.round(replay - start),
          replayMs: Math.round(end - replay),
        });
      }
    }
  } else
    for (const size of writes ? [100000] : daily ? [1000000] : [10000, 100000, 1000000]) {
      await db.pool.query('TRUNCATE exchange_portfolio_trades');
      const insert = `INSERT INTO exchange_portfolio_trades
      (account_id,venue,trade_id,instrument_name,underlying,expiry,strike,option_right,direction,amount,price_usd,traded_at)
      SELECT CASE WHEN i%11=0 THEN 'other' ELSE 'bench' END,'thalex',i::text,'test',
        CASE WHEN i%100=0 THEN 'ETH' ELSE 'BTC' END,'2027-01-01',1000,'call','buy',1,20,
        timestamptz '2026-01-01 00:00Z' + (i/4)*interval '1 second'
      FROM generate_series(1,$1::integer) i`;
      if (writes) {
        for (const migrated of [false, true]) {
          if (migrated) await db.applyMigrations();
          const samples = [];
          for (let i = 0; i < 4; i++) {
            await db.pool.query('TRUNCATE exchange_portfolio_trades');
            const start = performance.now();
            await db.pool.query(insert, [size]);
            const inserted = performance.now();
            if (migrated)
              await db.pool.query("SELECT exchange_refresh_trade_days('bench','thalex',14)");
            samples.push({
              insertMs: Math.round(inserted - start),
              totalMs: Math.round(performance.now() - start),
            });
          }
          console.log({ migrated, samples });
        }
        continue;
      }
      for (const indexed of daily ? [false] : [false, true]) {
        if (indexed)
          await db.pool.query(
            'CREATE INDEX bench_asset ON exchange_portfolio_trades(account_id,venue,underlying,traded_at DESC,trade_id DESC)',
          );
        const start = performance.now();
        await db.pool.query(insert, [size]);
        const insertMs = Math.round(performance.now() - start);
        await db.pool.query('ANALYZE exchange_portfolio_trades');
        if (daily) {
          await db.applyMigrations();
          const started = performance.now();
          await db.pool.query("SELECT exchange_refresh_trade_days('bench','thalex',14)");
          console.log({ backfillMs: performance.now() - started });
          for (const asset of [undefined, 'BTC', 'ETH']) {
            const raw = await store.loadTradeSummary('bench', 'thalex', asset);
            const fast = await optimized.loadTradeSummary('bench', 'thalex', asset);
            if (JSON.stringify(raw) !== JSON.stringify(fast)) throw new Error('Ledger mismatch');
            for (const concurrency of [1, 10]) {
              const times = await sample(
                () => optimized.loadTradeSummary('bench', 'thalex', asset),
                concurrency,
                100,
              );
              console.log({ asset, concurrency, times });
            }
          }
          continue;
        }
        for (const concurrency of [1, 10]) {
          const fills = (asset) =>
            sample(() => store.loadTrades('bench', 'thalex', 101, asset), concurrency, 100);
          console.log(
            JSON.stringify({
              size,
              indexed,
              insertMs,
              concurrency,
              rare: await fills('ETH'),
              common: await fills('BTC'),
              all: await fills(),
              summary: await sample(
                () => store.loadTradeSummary('bench', 'thalex'),
                concurrency,
                100,
              ),
            }),
          );
        }
        await db.pool.query('TRUNCATE exchange_portfolio_trades');
        if (indexed) await db.pool.query('DROP INDEX bench_asset');
      }
    }
} finally {
  await db.drop();
}
