import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { PostgresExchangePortfolioLedgerStore } from './exchange-portfolio-ledger-store.js';

describe('exchange history reads', () => {
  it('filters the authenticated scope and underlying before limiting fills', async () => {
    const query = vi.fn(async (_sql: string, _values: unknown[]) => ({ rows: [] }));
    const store = new PostgresExchangePortfolioLedgerStore(() => ({ query }) as unknown as Pool);
    await store.loadTrades('scoped-wallet', 'paradex', 101, 'BTC');
    expect(query.mock.calls[0]?.[1]).toEqual(['scoped-wallet', 'paradex', 101, 'BTC']);
    const sql = query.mock.calls[0]![0];
    expect(sql).toMatch(
      /WHERE account_id = \$1 AND venue = \$2\s+AND \(\$4::text IS NULL OR underlying = \$4\)[\s\S]+LIMIT \$3/,
    );
    expect(sql).toContain('ORDER BY traded_at DESC, trade_id DESC');
  });

  it.each([
    null,
    0,
    -12.5,
  ])('preserves reported P&L %s and missing-value counts', async (reported) => {
    const first = new Date('2026-10-01T00:00:00Z');
    const last = new Date('2026-10-07T00:00:00Z');
    const query = vi.fn(async (_sql: string, _values: unknown[]) => ({
      rows: [
        {
          trade_count: '250',
          gross_buy_premium_usd: 1000,
          gross_sell_premium_usd: 2000,
          known_fees_usd: reported,
          realized_pnl_usd: reported,
          fills_without_fee: '200',
          fills_without_realized_pnl: '249',
          history_from: first,
          last_trade_at: last,
          trades_synced_at: last,
        },
      ],
    }));
    const store = new PostgresExchangePortfolioLedgerStore(() => ({ query }) as unknown as Pool);
    expect(await store.loadTradeSummary('scoped-wallet', 'paradex', 'BTC')).toMatchObject({
      tradeCount: 250,
      knownFeesUsd: reported,
      realizedPnlUsd: reported,
      fillsWithoutFee: 200,
      fillsWithoutRealizedPnl: 249,
      historyFromMs: first.getTime(),
      lastTradeAtMs: last.getTime(),
    });
    expect(query.mock.calls[0]?.[1]).toEqual(['scoped-wallet', 'paradex', 'BTC']);
    expect(query.mock.calls[0]?.[0]).not.toMatch(/COALESCE\(SUM\(t\.(?:fee_usd|realized_pnl_usd)/);
  });
});
