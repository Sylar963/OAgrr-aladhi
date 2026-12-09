import type { PaperTradeActivityRow } from '@oggregator/db';
import type { AtomicSettlementResult, Fill, Order } from '@oggregator/trading';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  settleAccount: vi.fn(),
  listFills: vi.fn(async (): Promise<Array<Partial<Fill>>> => []),
  getTrade: vi.fn(async () => null),
}));

vi.mock('../../trading-services.js', () => ({
  orderRepository: { listFills: mocks.listFills, getOrder: vi.fn(async () => null) },
  paperTradingStore: {
    enabled: true,
    getTrade: mocks.getTrade,
    listTradePositions: vi.fn(async () => []),
    listTradeOrders: vi.fn(async () => []),
    listTradeNotes: vi.fn(async () => []),
    listTradeActivities: vi.fn(async () => []),
    listTradeFills: vi.fn(async () => []),
  },
  pnlService: { snapshot: vi.fn() },
  requireAtomicPaperExecutor: () => ({ settleAccount: mocks.settleAccount }),
}));

vi.mock('../../chain-engines.js', () => ({ chainEngines: {} }));

vi.mock('./events.js', () => ({
  paperEvents: { emitOrder: vi.fn(), emitTrade: vi.fn(), emitActivity: vi.fn() },
}));

vi.mock('../../paper-write-gate.js', () => ({ assertPaperWritesAllowed: vi.fn() }));

const { settleExpiredPositionsForAccount } = await import('./workspace.js');
const { paperEvents } = await import('./events.js');

const ASOF = new Date('2026-04-26T08:05:00Z');
const ACCT = 'acct_test';
const ACTOR = { kind: 'settlement', id: 'settlement-cron' } as const;
const log = { warn: vi.fn(), info: vi.fn() };

function event(id: string, tradeId: string | null): AtomicSettlementResult['events'][number] {
  const fill: Fill = {
    id: `fil_${id}`,
    orderId: `ord_${id}`,
    legIndex: 0,
    venue: 'deribit',
    side: 'sell',
    optionRight: 'call',
    underlying: 'BTC',
    expiry: '2026-04-25',
    strike: 30_000,
    quantity: 1,
    requestedQuantity: 1,
    quantityUnit: 'base',
    contractMultiplierBase: null,
    nativeQuantity: null,
    requestedNativeQuantity: null,
    nativeMinQuantity: null,
    nativeQuantityStep: null,
    nativePriceTick: null,
    priceUsd: 5_000,
    iv: null,
    feesUsd: 1,
    slippageUsd: 0,
    partialFill: false,
    benchmarkBidUsd: null,
    benchmarkAskUsd: null,
    benchmarkMidUsd: 5_000,
    underlyingSpotUsd: 35_000,
    source: 'settlement',
    filledAt: ASOF,
  };
  const order: Order = {
    id: fill.orderId,
    clientOrderId: `c_${id}`,
    accountId: ACCT,
    mode: 'paper',
    kind: 'market',
    status: 'filled',
    legs: [],
    submittedAt: ASOF,
    filledAt: ASOF,
    rejectionReason: null,
    totalDebitUsd: -4_999,
  };
  const activity: PaperTradeActivityRow = {
    id: `act_${id}`,
    accountId: ACCT,
    tradeId,
    kind: 'trade_settled',
    summary: 's',
    payload: {},
    ts: ASOF,
  };
  return { order, fill, tradeId, activity, stateVersion: '1' };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listFills.mockResolvedValue([]);
});

describe('settleExpiredPositionsForAccount (server orchestration)', () => {
  it('passes the actor, spot resolver, and as-of time to the atomic executor', async () => {
    mocks.settleAccount.mockResolvedValue({ events: [], skipped: [] });
    const resolveSpot = vi.fn(async () => 35_000);
    await settleExpiredPositionsForAccount(ACCT, ASOF, { actor: ACTOR, resolveSpot, log });
    const input = mocks.settleAccount.mock.calls[0]![0];
    expect(input).toMatchObject({ accountId: ACCT, actor: ACTOR, asOf: ASOF });
    await input.resolveSpot('BTC', '2026-04-25');
    expect(resolveSpot).toHaveBeenCalledWith('BTC', '2026-04-25', ASOF);
  });

  it('emits each committed settlement after the executor returns and reports counts', async () => {
    mocks.settleAccount.mockResolvedValue({
      events: [event('a', 'trd_1'), event('b', null)],
      skipped: [{ underlying: 'ETH', expiry: '2026-04-25', reason: 'no_spot' }],
    });
    const result = await settleExpiredPositionsForAccount(ACCT, ASOF, {
      actor: ACTOR,
      resolveSpot: async () => 35_000,
      log,
    });
    expect(result).toEqual({
      fillsCount: 2,
      settledTradeIds: ['trd_1'],
      skipped: [{ underlying: 'ETH', expiry: '2026-04-25', reason: 'no_spot' }],
    });
    expect(paperEvents.emitOrder).toHaveBeenCalledTimes(2);
    expect(paperEvents.emitActivity).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ tradeId: 'trd_1' }),
      'failed to emit settled trade detail',
    );
  });

  it('attributes the settlement venue from the most recent fill on the leg', async () => {
    mocks.settleAccount.mockResolvedValue({ events: [], skipped: [] });
    mocks.listFills.mockResolvedValue([
      { underlying: 'BTC', expiry: '2026-04-25', strike: 30_000, optionRight: 'call', venue: 'okx' },
      { underlying: 'BTC', expiry: '2026-04-25', strike: 30_000, optionRight: 'call', venue: 'deribit' },
    ]);
    await settleExpiredPositionsForAccount(ACCT, ASOF, {
      actor: ACTOR,
      resolveSpot: async () => 35_000,
      log,
    });
    const { attributionVenue } = mocks.settleAccount.mock.calls[0]![0];
    expect(
      await attributionVenue({ underlying: 'BTC', expiry: '2026-04-25', strike: 30_000, optionRight: 'call' }),
    ).toBe('okx');
    expect(
      await attributionVenue({ underlying: 'BTC', expiry: '2026-04-25', strike: 1, optionRight: 'put' }),
    ).toBe('deribit');
  });

  it('emits nothing when the executor fails', async () => {
    mocks.settleAccount.mockRejectedValue(new Error('conflict'));
    await expect(
      settleExpiredPositionsForAccount(ACCT, ASOF, { actor: ACTOR, resolveSpot: async () => 1, log }),
    ).rejects.toThrow('conflict');
    expect(paperEvents.emitOrder).not.toHaveBeenCalled();
    expect(paperEvents.emitActivity).not.toHaveBeenCalled();
  });
});
