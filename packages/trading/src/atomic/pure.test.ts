import { describe, expect, it } from 'vitest';
import type { QuoteBook, QuoteProvider } from '../gateways/quote-provider.js';
import { aggregateInputs, ExecutionMarketGateway, isFreshInput } from './market-input.js';
import { residualQuantity, settlementCandidates } from './settlement-candidates.js';

const POLICY = { maxAgeMs: 60_000 };

describe('market inputs', () => {
  it('uses the oldest contributor for aggregate freshness', () => {
    const agg = aggregateInputs(
      [
        { value: 10, source: 'a', asOfMs: 5_000 },
        { value: 20, source: 'b', asOfMs: 2_000 },
      ],
      'mark',
    );
    expect(agg).toEqual({ value: 15, source: 'mark', asOfMs: 2_000 });
  });

  it('marks an aggregate untimestamped when any contributor is', () => {
    const agg = aggregateInputs(
      [
        { value: 10, source: 'a', asOfMs: 5_000 },
        { value: 20, source: 'b', asOfMs: null },
      ],
      'mark',
    );
    expect(agg?.asOfMs).toBeNull();
    expect(isFreshInput(agg?.asOfMs, 5_000, POLICY)).toBe(false);
  });

  it('rejects future, missing, and over-age timestamps', () => {
    expect(isFreshInput(null, 10_000, POLICY)).toBe(false);
    expect(isFreshInput(10_001, 10_000, POLICY)).toBe(false);
    expect(isFreshInput(1, 60_002, POLICY)).toBe(false);
    expect(isFreshInput(2, 60_002, POLICY)).toBe(true);
  });

  it('builds a mark input from every venue mark with the oldest source time', async () => {
    const book = (venue: QuoteBook['venue'], markUsd: number, asOfMs: number) =>
      ({ venue, markUsd, asOfMs, underlyingPriceUsd: 100 }) as QuoteBook;
    const quotes: QuoteProvider = {
      getBooks: async () => [book('deribit', 10, 9_000), book('okx', 14, 7_000)],
      getMark: async () => null,
    };
    const gateway = new ExecutionMarketGateway(quotes);
    const key = { underlying: 'BTC', expiry: '2026-12-25', strike: 1, optionRight: 'call' as const };
    expect(await gateway.markInput(key)).toMatchObject({ value: 12, asOfMs: 7_000 });
    expect(await gateway.spotInput(key, [])).toMatchObject({ value: 100, asOfMs: 9_000 });
  });
});

describe('settlement candidates', () => {
  const asOf = new Date('2026-10-16T08:05:00Z');
  const expired = { underlying: 'BTC', expiry: '2026-10-16', strike: 1, optionRight: 'call' as const };
  const live = { ...expired, expiry: '2026-10-17' };

  it('includes each open trade leg even when the account nets flat', () => {
    const candidates = settlementCandidates(
      [{ ...expired, netQuantity: 0 }],
      [
        { ...expired, tradeId: 'b', netQuantity: -1 },
        { ...expired, tradeId: 'a', netQuantity: 1 },
      ],
      asOf,
    );
    expect(candidates).toEqual([
      { kind: 'trade', tradeId: 'a', instrument: expired },
      { kind: 'trade', tradeId: 'b', instrument: expired },
    ]);
  });

  it('adds a residual for account quantity no trade owns and ignores unexpired rows', () => {
    const candidates = settlementCandidates(
      [
        { ...expired, netQuantity: 3 },
        { ...live, netQuantity: 2 },
      ],
      [{ ...expired, tradeId: 'a', netQuantity: 1 }],
      asOf,
    );
    expect(candidates).toEqual([
      { kind: 'trade', tradeId: 'a', instrument: expired },
      { kind: 'residual', instrument: expired },
    ]);
    expect(residualQuantity(3, [{ ...expired, netQuantity: 1 }])).toBe(2);
    expect(residualQuantity(1, [{ ...expired, netQuantity: 1 }])).toBe(0);
  });
});
