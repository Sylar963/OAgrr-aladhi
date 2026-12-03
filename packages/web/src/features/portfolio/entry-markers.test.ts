import type { ExchangePortfolioTrade, PositionLeg, StrategyGroup, StrategyGroupLeg } from '@oggregator/protocol';
import { describe, expect, it } from 'vitest';

import { candleIndexAt, entryConnections, strategyEntries, type PlacedEntry } from './entry-markers';
import { strategyBias } from './strategy-label';

const T0 = Date.parse('2026-10-20T10:00:00Z');

function trade(overrides: Partial<ExchangePortfolioTrade> = {}): ExchangePortfolioTrade {
  return {
    venue: 'thalex', tradeId: 'fill', orderId: null, groupId: null,
    instrumentName: 'BTC-20261106-80000-C', underlying: 'BTC', expiry: '2026-11-06',
    strike: 80_000, optionRight: 'call', direction: 'buy', amount: 1, priceUsd: 500,
    feeUsd: null, realizedPnlUsd: null, liquidityRole: null, timestampMs: T0,
    underlyingPriceUsd: 80_000, ...overrides,
  };
}

function position(overrides: Partial<PositionLeg>): PositionLeg {
  return {
    legId: 'leg',
    underlying: 'BTC',
    expiry: '2026-11-06',
    strike: 80_000,
    optionRight: 'call',
    size: 1,
    entryPriceUsd: 1_000,
    entryIv: null,
    entryIvSource: 'fill',
    realizedPnlUsd: 0,
    entryTs: T0,
    venueHint: 'thalex',
    source: 'thalex',
    ...overrides,
  } as PositionLeg;
}

function group(
  kind: StrategyGroup['kind'],
  legs: StrategyGroupLeg[],
  underlying = 'BTC',
): StrategyGroup {
  const net = legs.reduce((acc, l) => acc + l.entryPriceUsd * l.size, 0);
  return {
    groupId: `${kind}:${legs.map((l) => l.legId).join('+')}`,
    kind,
    underlying,
    expiry: '2026-11-06',
    legIds: legs.map((l) => l.legId),
    legs,
    netEntryPremiumUsd: net,
    debitOrCredit: net > 0 ? 'debit' : 'credit',
    maxProfitUsd: null,
    maxLossUsd: null,
    breakEvenSpotsUsd: [],
    grossDebitUsd: 0,
    grossCreditUsd: 0,
    totals: {
      netDeltaCoin: 0,
      optionsDeltaCoin: 0,
      linearDeltaCoin: 0,
      netGammaUsd: 0,
      netVegaUsd: 0,
      netThetaUsd: 0,
      netVannaUsd: 0,
      netVolgaUsd: 0,
      unrealizedPnlUsd: 0,
    },
  };
}

const leg = (
  legId: string,
  strike: number,
  optionRight: 'call' | 'put',
  size: number,
): StrategyGroupLeg => ({
  legId,
  strike,
  optionRight,
  size,
  entryPriceUsd: 500,
});

describe('strategyBias', () => {
  it('reads direction from naked legs and verticals', () => {
    expect(strategyBias(group('naked', [leg('a', 80_000, 'call', 1)]))).toBe('bull');
    expect(strategyBias(group('naked', [leg('a', 80_000, 'call', -1)]))).toBe('bear');
    expect(strategyBias(group('naked', [leg('a', 80_000, 'put', 1)]))).toBe('bear');
    expect(strategyBias(group('naked', [leg('a', 80_000, 'put', -1)]))).toBe('bull');
    expect(
      strategyBias(
        group('call_spread', [leg('a', 80_000, 'call', 1), leg('b', 85_000, 'call', -1)]),
      ),
    ).toBe('bull');
    expect(
      strategyBias(
        group('call_spread', [leg('a', 80_000, 'call', -1), leg('b', 85_000, 'call', 1)]),
      ),
    ).toBe('bear');
    expect(
      strategyBias(group('put_spread', [leg('a', 75_000, 'put', -1), leg('b', 80_000, 'put', 1)])),
    ).toBe('bear');
    expect(
      strategyBias(group('put_spread', [leg('a', 75_000, 'put', 1), leg('b', 80_000, 'put', -1)])),
    ).toBe('bull');
  });

  it('reads vol side from straddles, strangles and iron structures', () => {
    expect(
      strategyBias(group('strangle', [leg('a', 75_000, 'put', -1), leg('b', 85_000, 'call', -1)])),
    ).toBe('short_vol');
    expect(
      strategyBias(group('straddle', [leg('a', 80_000, 'put', 1), leg('b', 80_000, 'call', 1)])),
    ).toBe('long_vol');
    const condor = [
      leg('a', 70_000, 'put', 1),
      leg('b', 75_000, 'put', -1),
      leg('c', 85_000, 'call', -1),
      leg('d', 90_000, 'call', 1),
    ];
    expect(strategyBias(group('iron_condor', condor))).toBe('short_vol');
    expect(
      strategyBias(
        group(
          'iron_condor',
          condor.map((l) => ({ ...l, size: -l.size })),
        ),
      ),
    ).toBe('long_vol');
    const itmFly = [
      leg('a', 79_500, 'call', 1),
      leg('b', 80_500, 'call', -1),
      leg('c', 80_500, 'put', -1),
      leg('d', 81_500, 'put', 1),
    ];
    expect(strategyBias(group('iron_butterfly', itmFly))).toBe('short_vol');
  });
});

describe('strategyEntries', () => {
  it('expands an averaged venue position into its individual opening fills', () => {
    const naked = group('naked', [leg('a', 80_000, 'call', 3)]);
    const entries = strategyEntries([naked], [position({ legId: 'a', size: 3 })], 'BTC', [
      trade({ tradeId: 'second', amount: 2, priceUsd: 300, timestampMs: T0 + 1_000, underlyingPriceUsd: 79_000 }),
      trade({ tradeId: 'first' }),
      trade({ tradeId: 'other-strike', strike: 85_000 }),
      trade({ tradeId: 'other-expiry', expiry: '2026-12-25' }),
      trade({ tradeId: 'other-right', optionRight: 'put' }),
      trade({ tradeId: 'other-venue', venue: 'paradex' }),
    ]);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => [entry.openedAtMs, entry.spotUsd, entry.fill])).toEqual([
      [T0, 80_000, { size: 1, priceUsd: 500 }],
      [T0 + 1_000, 79_000, { size: 2, priceUsd: 300 }],
    ]);
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(2);
    expect(entries[0]?.connectionKey).toBe(entries[1]?.connectionKey);
  });

  it('excludes earlier closed cycles and closing fills but keeps additions before a partial close', () => {
    const naked = group('naked', [leg('a', 80_000, 'call', 2)]);
    const entries = strategyEntries([naked], [position({ legId: 'a', size: 2 })], 'BTC', [
      trade({ tradeId: 'old-open', timestampMs: T0 - 2_000 }),
      trade({ tradeId: 'old-close', direction: 'sell', timestampMs: T0 - 1_000 }),
      trade({ tradeId: 'open', amount: 2 }),
      trade({ tradeId: 'partial-close', direction: 'sell', timestampMs: T0 + 1_000 }),
      trade({ tradeId: 'add', timestampMs: T0 + 2_000 }),
    ]);
    expect(entries.map((entry) => entry.id.split(':').at(-1))).toEqual(['open', 'add']);
  });

  it('clips a reversal to its opening quantity and handles short additions', () => {
    const naked = group('naked', [leg('a', 80_000, 'call', -2)]);
    const entries = strategyEntries([naked], [position({ legId: 'a', size: -2 })], 'BTC', [
      trade({ tradeId: 'old-long', amount: 3, timestampMs: T0 - 1_000 }),
      trade({ tradeId: 'reverse', direction: 'sell', amount: 4 }),
      trade({ tradeId: 'add', direction: 'sell', timestampMs: T0 + 1_000 }),
      trade({ tradeId: 'add', direction: 'sell', timestampMs: T0 + 1_000 }),
    ]);
    expect(entries.map((entry) => entry.fill?.size)).toEqual([-1, -1]);
    expect(entries.map((entry) => entry.bias)).toEqual(['bear', 'bear']);
  });

  it('uses the candle fallback for verified fills without a spot anchor', () => {
    const naked = group('naked', [leg('a', 80_000, 'call', 1)]);
    const entries = strategyEntries([naked], [position({ legId: 'a', entryIvSource: 'first_seen' })], 'BTC', [
      trade({ underlyingPriceUsd: null }),
    ]);
    expect(entries[0]).toMatchObject({ spotUsd: null, openedAtMs: T0 });
  });

  it('emits one entry per structure, anchored at the last leg fill', () => {
    const strangle = group('strangle', [leg('p', 75_000, 'put', -1), leg('c', 85_000, 'call', -1)]);
    const positions = [
      position({ legId: 'p', entryTs: T0, entryUnderlyingUsd: 80_100 }),
      position({ legId: 'c', entryTs: T0 + 3 * 3_600_000, entryUnderlyingUsd: 80_900 }),
    ];

    const [entry, ...rest] = strategyEntries([strangle], positions, 'BTC');

    expect(rest).toHaveLength(0);
    expect(entry).toMatchObject({
      bias: 'short_vol',
      openedAtMs: T0 + 3 * 3_600_000,
      spotUsd: 80_900,
      leggedOverMs: 3 * 3_600_000,
    });
  });

  it('skips other underlyings and structures whose legs are gone', () => {
    const eth = group('naked', [leg('e', 2_000, 'call', 1)], 'ETH');
    const orphan = group('naked', [leg('missing', 80_000, 'call', 1)]);
    expect(
      strategyEntries([eth, orphan], [position({ legId: 'e', underlying: 'ETH' })], 'BTC'),
    ).toEqual([]);
  });

  it('leaves spot null when the leg has no fill anchor', () => {
    const naked = group('naked', [leg('a', 80_000, 'call', 1)]);
    expect(strategyEntries([naked], [position({ legId: 'a' })], 'BTC')[0]?.spotUsd).toBeNull();
  });

  it('withholds a spread when either venue leg only has an observation timestamp', () => {
    const spread = group('put_spread', [leg('p', 64_000, 'put', 1), leg('s', 70_000, 'put', -1)]);
    for (const source of ['thalex', 'derive', 'paradex'] as const) {
      expect(
        strategyEntries(
          [spread],
          [
            position({ legId: 'p', source }),
            position({ legId: 's', source, entryIvSource: 'first_seen', entryTs: T0 + 86_400_000 }),
          ],
          'BTC',
        ),
      ).toEqual([]);
      expect(
        strategyEntries(
          [spread],
          [
            position({ legId: 'p', source }),
            position({ legId: 's', source, entryIvSource: undefined }),
          ],
          'BTC',
        ),
      ).toEqual([]);
    }
  });

  it('dates the December bull put spread from its November fills', () => {
    const spread = group('put_spread', [leg('p', 64_000, 'put', 1), leg('s', 70_000, 'put', -1)]);
    const openedAtMs = Date.parse('2026-11-14T03:54:09.522Z');
    const [entry] = strategyEntries(
      [spread],
      [
        position({ legId: 'p', source: 'paradex', entryTs: openedAtMs - 6 }),
        position({ legId: 's', source: 'paradex', entryTs: openedAtMs }),
      ],
      'BTC',
    );
    expect(entry?.openedAtMs).toBe(openedAtMs);
    expect(entry?.bias).toBe('bull');
  });

  it('withholds incomplete structures instead of dating them from the remaining leg', () => {
    const spread = group('put_spread', [leg('p', 64_000, 'put', 1), leg('s', 70_000, 'put', -1)]);
    expect(strategyEntries([spread], [position({ legId: 'p' })], 'BTC')).toEqual([]);
  });

  it('keeps explicit manual and paper entry dates without venue fill metadata', () => {
    const naked = group('naked', [leg('a', 80_000, 'call', 1)]);
    for (const source of ['manual', 'paper'] as const) {
      expect(
        strategyEntries(
          [naked],
          [position({ legId: 'a', source, entryIvSource: undefined })],
          'BTC',
        )[0]?.openedAtMs,
      ).toBe(T0);
    }
  });
});

describe('entryConnections', () => {
  it('connects matching manual entries in time order, including entries in the same candle', () => {
    const positions = [
      position({ legId: 'later', source: 'manual', entryTs: T0 + 100 }),
      position({ legId: 'first', source: 'manual' }),
      position({ legId: 'strike', source: 'manual', strike: 85_000 }),
      position({ legId: 'expiry', source: 'manual', expiry: '2026-12-25' }),
      position({ legId: 'put', source: 'manual', optionRight: 'put' }),
      position({ legId: 'short', source: 'manual', size: -1 }),
      position({ legId: 'venue', source: 'paradex' }),
    ];
    const groups = positions.map((p) => ({
      ...group('naked', [leg(p.legId, p.strike, p.optionRight, p.size)]), expiry: p.expiry,
    }));
    const placed = strategyEntries(groups, positions, 'BTC').reverse().map((entry): PlacedEntry => ({
      entry, time: T0 / 1000, price: 80_000, approx: false,
    }));
    expect(entryConnections(placed).map((sequence) => sequence.map((point) => point.entry.id))).toEqual([
      ['naked:first', 'naked:later'],
    ]);
    expect(entryConnections([])).toEqual([]);
  });

  it('keeps multi-leg strategy entries out of averaging connections', () => {
    const spread = group('call_spread', [leg('a', 80_000, 'call', 1), leg('b', 85_000, 'call', -1)]);
    const entries = strategyEntries([spread], [position({ legId: 'a' }), position({ legId: 'b' })], 'BTC');
    expect(entries[0]?.connectionKey).toBeNull();
  });
});

describe('candleIndexAt', () => {
  const candles = [1_000, 2_000, 3_000];

  it('finds the candle containing the timestamp', () => {
    expect(candleIndexAt(candles, 999, 1_000)).toBe(-1);
    expect(candleIndexAt(candles, 1_000, 1_000)).toBe(0);
    expect(candleIndexAt(candles, 2_999, 1_000)).toBe(1);
    expect(candleIndexAt(candles, 3_999, 1_000)).toBe(2);
  });

  it('does not move later entries onto the last loaded candle', () => {
    expect(candleIndexAt(candles, 4_000, 1_000)).toBe(-1);
    expect(candleIndexAt(candles, 9_999, 1_000)).toBe(-1);
    expect(candleIndexAt([], 1_000, 1_000)).toBe(-1);
  });

  it('does not move entries across gaps in candle history', () => {
    expect(candleIndexAt([1_000, 3_000], 2_500, 1_000)).toBe(-1);
  });
});
