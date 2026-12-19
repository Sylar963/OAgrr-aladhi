import { exposureFlow, exposureMarks, exposurePanels } from './exposure-panels.js';
import type { TradeEvent } from '../runtime/trades/types.js';
import type { ExposureFrame } from '@oggregator/protocol';
import { expect, it } from 'vitest';
import { cdf } from '../feeds/thalex/bs-solver.js';
import { computeExposureSurface, exposureNodes } from './exposure-surface.js';

const now = Date.UTC(2026, 11, 19, 4);
const hour = 3600000;
const expiry = now + 4 * hour;
const leg: ExposureFrame['contracts'][number] = {
  symbol: 'C',
  exchangeSymbol: 'C',
  strike: 50000,
  right: 'call',
  expiryTs: expiry,
  expiryEstimated: false,
  contractSize: 0.5,
  quoteTs: now,
  spot: 50000,
  forward: 50000,
  markIv: 0.6,
  oi: 10,
  book: { dealerContracts: 4, flowContracts: 3, lastOi: 10, lastSnapshotTs: now },
};
function frame(...contracts: ExposureFrame['contracts']): ExposureFrame {
  return {
    underlying: 'BTC',
    venue: 'deribit',
    version: 1,
    observedAt: now,
    chainAsOf: now,
    expiry: '2026-12-19',
    contracts,
  };
}
const single = { moves: [0], times: [now] };
it('checks forward charm against independent delta differences at two step sizes', () => {
  for (const move of [-0.01, 0, 0.01]) {
    const spot = 50000 * (1 + move);
    const delta = (hours: number) => {
      const vol = 0.6 * Math.sqrt(hours / (365 * 24));
      return 2 * cdf(Math.log(spot / 50000) / vol + vol / 2);
    };
    const cell = computeExposureSurface(frame(leg), { ...single, moves: [move] }).columns[0]!
      .cells[0]!;
    for (const h of [1 / 60, 1 / 120])
      expect(cell.charmBtcPerHour).toBeCloseTo((delta(4 - h) - delta(4 + h)) / (2 * h), 5);
    expect(cell.hedgeUsdPerHour).toBeCloseTo(-spot * cell.charmBtcPerHour!, 8);
    expect(cell.flowShare).toBeCloseTo(0.3);
  }
});
it('offsets calls and puts and separates gross from signed inventory', () => {
  const pair = frame(leg, { ...leg, right: 'put', book: { ...leg.book!, dealerContracts: -4 } });
  const net = computeExposureSurface(pair, single).columns[0]!.cells[0]!;
  expect(net.gexUsdPerPct).toBe(0);
  expect(net.charmBtcPerHour).toBe(0);
  const gross = computeExposureSurface(pair, { ...single, model: 'gross' }).columns[0]!;
  expect(gross.cells[0]!.gexUsdPerPct).toBeGreaterThan(0);
  expect(gross.cells[0]!.hedgeUsdPerHour).toBeNull();
  expect(gross.nodes).toBeNull();
});
it('uses actual remaining seconds and terminates exactly at settlement', () => {
  const { columns } = computeExposureSurface(frame(leg), {
    times: [expiry - hour, expiry - 1000, expiry],
  });
  expect(columns[1]!.cells[40]!.gexUsdPerPct).toBeGreaterThan(
    59 * columns[0]!.cells[40]!.gexUsdPerPct,
  );
  expect(columns[1]!.underResolved).toBe(true);
  expect(columns[2]!.cells.every((c) => c === null)).toBe(true);
  expect(computeExposureSurface(frame(leg)).columns.at(-1)?.time).toBe(expiry);
});
it('keeps missing and future inputs out of the signed model', () => {
  const data = frame(
    { ...leg, book: null },
    { ...leg, markIv: 0 },
    { ...leg, quoteTs: now + 1 },
    { ...leg, oi: null },
  );
  const surface = computeExposureSurface(data, single);
  expect(surface.skipped).toMatchObject({ missingIv: 1, future: 1, missingOi: 1 });
  expect(surface.columns[0]!.cells[0]).toBeNull();
  expect(
    computeExposureSurface(data, { ...single, model: 'conventional' }).columns[0]!.cells[0]!
      .gexUsdPerPct,
  ).toBeGreaterThan(0);
  expect(() => computeExposureSurface(data, { times: [now - 1] })).toThrow();
  expect(() => computeExposureSurface(data, { moves: [0, 0] })).toThrow();
});
it('preserves multiple crossings and ignores flat zero intervals', () => {
  expect(exposureNodes([1, 2, 3, 4, 5, 6, 7, 8], [-1, 1, 0, -1, 0, 0, 1, -1])).toEqual({
    crossings: [1.5, 3, 7.5],
    directions: [1, -1, -1],
    peaks: [2, 7],
    troughs: [4],
  });
});

it('rejects stale inventory and exposes mixed fallback attribution', () => {
  const stale = { ...leg, book: { ...leg.book!, lastSnapshotTs: now - hour } };
  const missing = computeExposureSurface(frame(stale), single);
  expect(missing.skipped.staleBook).toBe(1);
  expect(missing.columns[0]!.cells[0]).toBeNull();
  const mixed = computeExposureSurface(frame(leg, stale), single).columns[0]!;
  expect(mixed.fallbackContracts).toBe(1);
  expect(mixed.cells[0]!.flowShare).toBeCloseTo((0.3 * 4) / 14);
});

it('scales closed inventory and only signs incremental OI by the conventional prior', () => {
  const reduced = computeExposureSurface(frame({ ...leg, oi: 2 }), single);
  expect(reduced.positions[0]?.btc).toBeCloseTo(0.4);
  const grown = computeExposureSurface(frame({ ...leg, oi: 15 }), single);
  expect(grown.positions[0]?.btc).toBeCloseTo(4.5);
  expect(grown.columns[0]!.cells[0]?.flowShare).toBeCloseTo(0.2);
  expect(grown.columns[0]?.fallbackContracts).toBe(1);
  expect(computeExposureSurface(frame({ ...leg, book: null }), single).positions).toEqual([]);
});

it('reconciles one BTC call and put delta, deduplicates prints and excludes future or ambiguous legs', () => {
  const data = frame(leg, { ...leg, right: 'put', exchangeSymbol: 'P', markIv: 0.4 });
  const trade: TradeEvent = {
    tradeId: '1',
    venue: 'deribit',
    underlying: 'BTC',
    side: 'buy',
    instrument: leg.exchangeSymbol,
    price: 1,
    iv: 0.5,
    indexPrice: 50000,
    markPrice: null,
    size: 1,
    timestamp: now,
    isBlock: false,
  };
  const result = exposureFlow(data, [
    trade,
    trade,
    { ...trade, tradeId: '2', instrument: 'P', side: 'sell' },
    { ...trade, tradeId: '3', isBlock: true },
    { ...trade, tradeId: '4', iv: null },
    { ...trade, tradeId: '5', timestamp: now + 1 },
    { ...trade, tradeId: null },
    { ...trade, tradeId: null, timestamp: now - 50 },
  ]);
  expect(result.used).toBe(3);
  expect(result.estimated).toBe(1);
  expect(result.excluded).toBe(3);
  expect(
    exposureFlow(data, [
      trade,
      { ...trade, tradeId: '2', instrument: 'P', side: 'sell' },
    ]).buckets.at(-1)?.btc,
  ).toBeCloseTo(1);
  const info = exposurePanels(data, 50000, [{ time: now + 1, ivs: {} }]);
  expect(info.atmIv).toBeCloseTo(0.5);
  expect(info.marks).toHaveLength(1);
  expect(exposureMarks(frame({ ...leg, quoteTs: now - 60001 })).ivs).toEqual({});
});

it('separates colliding symbols and ids, converts contract amounts once and isolates IV marks', () => {
  const data = frame(
    { ...leg, venue: 'deribit' },
    { ...leg, venue: 'okx', contractSize: 0.01, markIv: 0.5 },
  );
  data.venue = 'all';
  const trade: TradeEvent = {
    tradeId: '9',
    venue: 'deribit',
    underlying: 'BTC',
    side: 'buy',
    instrument: leg.exchangeSymbol,
    price: 1,
    iv: 0.5,
    indexPrice: 50000,
    markPrice: null,
    size: 1,
    timestamp: now,
    isBlock: false,
  };
  const okx: TradeEvent = { ...trade, venue: 'okx', side: 'sell', indexPrice: null, size: 100 };
  const result = exposureFlow(data, [trade, okx, okx]);
  expect(result.used).toBe(2);
  expect(result.estimated).toBe(1);
  expect(result.buckets.at(-1)?.btc).toBeCloseTo(0);
  expect(exposureMarks(data).ivs).toEqual({ C: 0.6, 'okx:C': 0.5 });
});

it('aggregates on one USD axis without including stale or differently settled contracts', async () => {
  const { aggregateExposure, auditExposure } = await import('./exposure-frame.js');
  const call = frame({ ...leg, contractSize: 1 }, { ...leg, quoteTs: now - 60001 });
  const okx = {
    ...frame({ ...leg, spot: null, forward: 50000, contractSize: 0.01, oi: 100 }),
    venue: 'okx' as const,
  };
  const late = { ...frame({ ...leg, expiryTs: expiry + hour }), venue: 'bybit' as const };
  const combined = aggregateExposure(
    [
      { venue: 'deribit', frame: call },
      { venue: 'okx', frame: okx },
      { venue: 'bybit', frame: late },
    ],
    call.expiry,
    now,
  );
  expect(auditExposure(combined)).toMatchObject({ contracts: 4, usableOiBtc: 11, staleQuotes: 1 });
  expect(combined.coverage?.[2]?.status).toBe('settlement');
  const total = computeExposureSurface(combined, { ...single, model: 'gross' });
  expect(total.positions).toEqual([{ strike: 50000, btc: 11 }]);
  const unit = computeExposureSurface(frame({ ...leg, contractSize: 1, oi: 1 }), {
    ...single,
    model: 'gross',
  });
  expect(total.columns[0]!.cells[0]!.gexUsdPerPct).toBeCloseTo(
    unit.columns[0]!.cells[0]!.gexUsdPerPct * 11,
  );
});

it('keeps stale and undated legacy quotes out of replay quantities and prices', () => {
  const result = computeExposureSurface(
    frame({ ...leg, quoteTs: null, spot: 100 }, { ...leg, quoteTs: now - 60001 }, leg),
    single,
  );
  expect(computeExposureSurface(frame({ ...leg, quoteTs: null }), single).referenceSpot).toBeNull();
  expect(result.skipped.staleQuote).toBe(2);
  expect(result.referenceSpot).toBe(50000);
  expect(result.positions).toEqual([{ strike: 50000, btc: 2 }]);
});

it('refines near-expiry node searches without moving the chart rows or filling settlement', () => {
  const { columns, prices } = computeExposureSurface(frame(leg), {
    times: [expiry - 600000, expiry - 1000, expiry],
  });
  expect(columns[0]?.cells).toHaveLength(prices.length);
  expect(columns[0]?.underResolved).toBe(false);
  expect(columns[0]?.nodes?.gamma.peaks).toHaveLength(1);
  expect(columns[1]?.underResolved).toBe(true);
  expect(columns[1]?.nodes).toBeNull();
  expect(columns[2]?.nodes).toBeNull();
});
