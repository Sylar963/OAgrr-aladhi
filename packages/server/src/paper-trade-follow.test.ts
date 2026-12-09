import type { PersistedPaperTradeMark } from '@oggregator/db';
import type { PaperFillDto, PaperTradeDetailDto, PaperTradeLegDto } from '@oggregator/protocol';
import { describe, expect, it, vi } from 'vitest';
import { buildPaperTradeFollow, settlementInstant } from './paper-trade-follow.js';
import { followedTradeFromDetail, PaperTradeFollower } from './paper-trade-follower.js';

const EXPIRY = '2026-10-20';
const OPENED = '2026-10-18T12:49:00.000Z';
const Q = 12.5;

function fill(over: Partial<PaperFillDto>): PaperFillDto {
  return {
    id: 'f',
    orderId: 'ord_open',
    legIndex: 0,
    venue: 'deribit',
    side: 'sell',
    optionRight: 'put',
    underlying: 'BTC',
    expiry: EXPIRY,
    strike: 81_500,
    quantity: Q,
    requestedQuantity: Q,
    quantityUnit: 'base',
    contractMultiplierBase: 1,
    nativeQuantity: Q,
    requestedNativeQuantity: Q,
    nativeMinQuantity: 0.1,
    nativeQuantityStep: 0.1,
    nativePriceTick: 0.0005,
    priceUsd: 560,
    feesUsd: 0,
    slippageUsd: 0,
    partialFill: false,
    benchmarkBidUsd: 560,
    benchmarkAskUsd: 580,
    benchmarkMidUsd: 570,
    underlyingSpotUsd: 81_880,
    filledAt: OPENED,
    ...over,
  };
}

function leg(over: Partial<PaperTradeLegDto>): PaperTradeLegDto {
  return {
    underlying: 'BTC',
    expiry: EXPIRY,
    strike: 81_500,
    optionRight: 'put',
    netQuantity: -Q,
    quantityUnit: 'base',
    avgEntryPriceUsd: 560,
    realizedPnlUsd: 0,
    feesUsd: 0,
    markPriceUsd: null,
    unrealizedPnlUsd: null,
    totalPnlUsd: null,
    openedAt: OPENED,
    lastFillAt: OPENED,
    delta: null,
    gamma: null,
    theta: null,
    vega: null,
    markIv: null,
    underlyingPriceUsd: null,
    marketSourceVenue: 'deribit',
    marketSourceLabel: 'DERIBIT',
    ...over,
  };
}

function order(id: string) {
  return {
    id,
    clientOrderId: id,
    accountId: 'acct',
    mode: 'paper' as const,
    kind: 'market' as const,
    status: 'filled' as const,
    legs: [],
    submittedAt: OPENED,
    filledAt: OPENED,
    rejectionReason: null,
    totalDebitUsd: null,
  };
}

const PUT_ENTRY = fill({ id: 'f_put', legIndex: 0, optionRight: 'put', strike: 81_500, priceUsd: 560, feesUsd: 3 });
const CALL_ENTRY = fill({
  id: 'f_call',
  legIndex: 1,
  optionRight: 'call',
  strike: 82_000,
  priceUsd: 602.4,
  feesUsd: 3,
  benchmarkBidUsd: 602.4,
  benchmarkAskUsd: 620,
  benchmarkMidUsd: 611,
});

function detail(over: Partial<PaperTradeDetailDto> = {}): PaperTradeDetailDto {
  return {
    id: 'trd_1',
    accountId: 'acct',
    underlying: 'BTC',
    label: 'Short strangle',
    strategyName: 'Short strangle',
    status: 'open',
    entrySpotUsd: 81_880,
    currentSpotUsd: null,
    openedAt: OPENED,
    closedAt: null,
    netPremiumUsd: 0,
    realizedPnlUsd: 0,
    unrealizedPnlUsd: 0,
    totalPnlUsd: 0,
    feesUsd: 6,
    openLegs: 2,
    risk: { delta: null, gamma: null, theta: null, vega: null },
    legs: [leg({}), leg({ optionRight: 'call', strike: 82_000, avgEntryPriceUsd: 602.4 })],
    orders: [{ intent: 'open', order: order('ord_open') }],
    fills: [PUT_ENTRY, CALL_ENTRY],
    notes: [],
    activity: [],
    ...over,
  };
}

function mark(ts: string, put: number, call: number, underlying = 81_000): PersistedPaperTradeMark {
  return {
    tradeId: 'trd_1',
    ts: new Date(ts),
    underlying: 'BTC',
    underlyingPriceUsd: underlying,
    legs: [
      { expiry: EXPIRY, strike: 81_500, optionRight: 'put', netQuantity: -Q, venue: 'deribit', markUsd: put, bidUsd: put - 10, askUsd: put + 10, closeFeeUsd: 1 },
      { expiry: EXPIRY, strike: 82_000, optionRight: 'call', netQuantity: -Q, venue: 'deribit', markUsd: call, bidUsd: call - 10, askUsd: call + 10, closeFeeUsd: 1 },
    ],
  };
}

const PREMIUM = Q * (560 + 602.4);
const ENTRY_CASH = PREMIUM - 6;

describe('buildPaperTradeFollow', () => {
  it('starts at the spread paid and values each sample at marks and at the closing touch', () => {
    const follow = buildPaperTradeFollow(
      detail(),
      [mark('2026-10-18T20:30:00.000Z', 900, 380, 80_600), mark('2026-10-19T12:00:00.000Z', 300, 400, 82_100)],
      null,
    );
    expect(follow.entryPremiumUsd).toBeCloseTo(PREMIUM, 6);
    expect(follow.entryFeesUsd).toBe(6);
    expect(follow.expiryAt).toBe(settlementInstant(EXPIRY));
    expect(follow.legs).toEqual([
      { expiry: EXPIRY, strike: 81_500, optionRight: 'put', entryQuantity: -Q },
      { expiry: EXPIRY, strike: 82_000, optionRight: 'call', entryQuantity: -Q },
    ]);

    const [entry, drawdown, recovery] = follow.points;
    expect(entry!.pnlMarkUsd).toBeCloseTo(ENTRY_CASH - Q * (570 + 611), 6);
    expect(entry!.pnlCloseUsd).toBeCloseTo(ENTRY_CASH - Q * (580 + 620), 6);
    expect(drawdown!.pnlMarkUsd).toBeCloseTo(ENTRY_CASH - Q * (900 + 380), 6);
    expect(drawdown!.pnlCloseUsd).toBeCloseTo(ENTRY_CASH - Q * (910 + 1 + 390 + 1), 6);
    expect(recovery!.underlyingUsd).toBe(82_100);
    expect(follow.worst).toEqual({
      ts: Date.parse('2026-10-18T20:30:00.000Z'),
      pnlUsd: drawdown!.pnlMarkUsd,
      underlyingUsd: 80_600,
    });
    expect(follow.settlement).toBeNull();
  });

  it('ends at the realized result of settlement with the kept share of premium', () => {
    const settledAt = '2026-10-20T08:00:00.000Z';
    const settlementFills = [
      fill({ id: 's_put', orderId: 'ord_settle_put', side: 'buy', priceUsd: 40.41, feesUsd: 2, filledAt: settledAt, underlyingSpotUsd: 81_459.59 }),
      fill({ id: 's_call', orderId: 'ord_settle_call', side: 'buy', optionRight: 'call', strike: 82_000, priceUsd: 0, feesUsd: 0, filledAt: settledAt, underlyingSpotUsd: 81_459.59 }),
    ];
    const follow = buildPaperTradeFollow(
      detail({
        status: 'closed',
        closedAt: settledAt,
        fills: [PUT_ENTRY, CALL_ENTRY, ...settlementFills],
        orders: [
          { intent: 'open', order: order('ord_open') },
          { intent: 'settlement', order: order('ord_settle_put') },
          { intent: 'settlement', order: order('ord_settle_call') },
        ],
      }),
      [mark('2026-10-19T12:00:00.000Z', 300, 400), mark('2026-10-20T09:00:00.000Z', 0, 0)],
      { priceUsd: 81_459.59, source: 'gateio' },
    );
    const final = ENTRY_CASH - Q * 40.41 - 2;
    expect(follow.settlement).toEqual({
      ts: Date.parse(settledAt),
      priceUsd: 81_459.59,
      source: 'gateio',
      pnlUsd: expect.closeTo(final, 6),
      keptFraction: expect.closeTo(final / PREMIUM, 9),
    });
    expect(follow.points.at(-1)).toEqual({
      ts: Date.parse(settledAt),
      underlyingUsd: 81_459.59,
      pnlMarkUsd: expect.closeTo(final, 6),
      pnlCloseUsd: expect.closeTo(final, 6),
    });
    expect(follow.points.some((point) => point.ts > Date.parse(settledAt))).toBe(false);
  });

  it('counts reduce fills only from the moment they happened and nulls samples with missing quotes', () => {
    const reduceAt = '2026-10-19T00:00:00.000Z';
    const reduceFill = fill({ id: 'r_put', orderId: 'ord_reduce', side: 'buy', quantity: 5, priceUsd: 700, feesUsd: 1, filledAt: reduceAt });
    const before = mark('2026-10-18T23:00:00.000Z', 700, 300);
    const after = mark('2026-10-19T01:00:00.000Z', 700, 300);
    after.legs[0]!.netQuantity = -7.5;
    const missing = mark('2026-10-19T02:00:00.000Z', 700, 300);
    missing.legs[1]!.markUsd = null;
    missing.legs[1]!.askUsd = null;
    const follow = buildPaperTradeFollow(
      detail({
        fills: [PUT_ENTRY, CALL_ENTRY, reduceFill],
        orders: [
          { intent: 'open', order: order('ord_open') },
          { intent: 'reduce', order: order('ord_reduce') },
        ],
      }),
      [before, after, missing],
      null,
    );
    const [, b, a, m] = follow.points;
    expect(b!.pnlMarkUsd).toBeCloseTo(ENTRY_CASH - Q * (700 + 300), 6);
    expect(a!.pnlMarkUsd).toBeCloseTo(ENTRY_CASH - 5 * 700 - 1 - 7.5 * 700 - Q * 300, 6);
    expect(m!.pnlMarkUsd).toBeNull();
    expect(m!.pnlCloseUsd).toBeNull();
    expect(follow.entryPremiumUsd).toBeCloseTo(PREMIUM, 6);
  });
});

describe('PaperTradeFollower', () => {
  const log = { info: vi.fn(), warn: vi.fn() };

  it('follows open option trades from events and drops them when they close', async () => {
    let emit: (trade: PaperTradeDetailDto) => void = () => {};
    const follower = new PaperTradeFollower({
      store: { enabled: true, writeMany: vi.fn(async () => {}), loadForTrade: vi.fn(), dispose: vi.fn() },
      quotes: { getBooks: vi.fn(async () => []) },
      underlyingPrice: () => null,
      loadOpenTrades: async () => [detail({ id: 'trd_boot' })],
      subscribe: (listener) => {
        emit = listener;
        return () => {};
      },
      log,
      now: () => Date.parse('2026-10-18T13:00:00.000Z'),
    });
    await follower.start();
    expect(follower.followedTradeIds()).toEqual(['trd_boot']);
    emit(detail());
    expect(follower.followedTradeIds().sort()).toEqual(['trd_1', 'trd_boot']);
    emit(detail({ status: 'closed' }));
    emit(detail({ id: 'trd_flat', legs: [leg({ netQuantity: 0 })] }));
    expect(follower.followedTradeIds()).toEqual(['trd_boot']);
    follower.dispose();
  });

  it('samples on the 10-minute boundary using each leg fill venue and skips expired legs', async () => {
    const writes: PersistedPaperTradeMark[][] = [];
    const getBooks = vi.fn(async (key: { optionRight: string }, venues: string[]) => {
      if (key.optionRight === 'call') throw new Error('venue down');
      return [{ venue: venues[0], markUsd: 570, bidUsd: 560, askUsd: 580, bidTakerFeeUsd: 1, askTakerFeeUsd: 2, underlyingPriceUsd: 81_950 }];
    });
    const follower = new PaperTradeFollower({
      store: { enabled: true, writeMany: vi.fn(async (rows) => void writes.push(rows)), loadForTrade: vi.fn(), dispose: vi.fn() },
      quotes: { getBooks: getBooks as never },
      underlyingPrice: () => null,
      loadOpenTrades: async () => [],
      subscribe: () => () => {},
      log,
      now: () => Date.parse('2026-10-18T13:07:31.000Z'),
    });
    follower.track(
      detail({
        fills: [{ ...PUT_ENTRY, venue: 'okx' }, CALL_ENTRY],
        legs: [
          leg({}),
          leg({ optionRight: 'call', strike: 82_000 }),
          leg({ expiry: '2026-10-17', strike: 80_000 }),
        ],
      }),
    );
    await follower.sampleOnce();
    const [row] = writes[0]!;
    expect(row!.ts.toISOString()).toBe('2026-10-18T13:00:00.000Z');
    expect(row!.underlyingPriceUsd).toBe(81_950);
    expect(row!.legs).toEqual([
      { expiry: EXPIRY, strike: 81_500, optionRight: 'put', netQuantity: -Q, venue: 'okx', markUsd: 570, bidUsd: 560, askUsd: 580, closeFeeUsd: 2 },
      { expiry: EXPIRY, strike: 82_000, optionRight: 'call', netQuantity: -Q, venue: 'deribit', markUsd: null, bidUsd: null, askUsd: null, closeFeeUsd: null },
    ]);
    expect(getBooks.mock.calls[0]![1]).toEqual(['okx']);
    follower.dispose();
  });

  it('ignores closed trades and trades with no open legs', () => {
    expect(followedTradeFromDetail(detail({ status: 'closed' }))).toBeNull();
    expect(followedTradeFromDetail(detail({ legs: [leg({ netQuantity: 0 })] }))).toBeNull();
  });
});
