import {
  InMemoryPositionStore,
  PortfolioRuntime,
  type PositionLeg,
  type ThalexAccountLedger,
} from '@oggregator/core';
import type { PortfolioPnlCurve, ShockGridCell } from '@oggregator/protocol';
import {
  NoopExchangePortfolioLedgerStore,
  type ExchangePortfolioLedgerStore,
  type ExchangeTradeSummary,
  type PersistedExchangeTrade,
} from '@oggregator/db';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PortfolioRefStore } from './assistant-market/portfolio-ref.js';
import type { AssistantMarketDataReader } from './assistant-market/market-data-reader.js';
import { SyntheticMarket } from './assistant-eval/synthetic-market.js';
import { readPortfolioAssistantConfiguration } from './portfolio-assistant-configuration.js';
import type { PortfolioAssistantContext } from './portfolio-assistant-context-builder.js';
import { buildAssistantEvidence } from './portfolio-assistant-evidence.js';

vi.mock('./portfolio-services.js', () => ({
  bootstrapPortfolioForAccount: vi.fn(async () => undefined),
  getOrCreatePortfolioRuntime: vi.fn(),
}));

const services = await import('./portfolio-services.js');
const {
  assemblePortfolioAssistantContext,
  compactPortfolioAssistantContext,
  buildAccountEquityFacts,
  buildRiskBudgetFacts,
  CONTEXT_COMPACTED_LIMITATION,
  PORTFOLIO_ASSISTANT_TOOL_HINTS,
  PortfolioAssistantContextBuilder,
  toShockFacts,
  trimPayoffFacts,
  trimShockFacts,
} = await import('./portfolio-assistant-context-builder.js');

const NOW = Date.parse('2026-10-07T12:00:00.000Z');
const SPOT = 83_886.66;
const ACCOUNT = 'acct-1';

function leg(
  legId: string,
  expiry: string,
  strike: number,
  size: number,
  entryPriceUsd: number,
): PositionLeg {
  return {
    legId,
    underlying: 'BTC',
    expiry,
    strike,
    optionRight: 'call',
    size,
    entryPriceUsd,
    entryIv: null,
    realizedPnlUsd: 0,
    entryTs: NOW - 86_400_000,
    venueHint: null,
    source: 'manual',
  };
}

function diagonalRuntime(): PortfolioRuntime {
  const market = new SyntheticMarket({
    underlying: 'BTC',
    spotUsd: SPOT,
    nowMs: NOW,
    basisPerYear: 0.03,
    atmFloor: 0.4,
    atmFrontPremium: 0.08,
    skew: -0.15,
    curvature: 0.6,
  });
  const store = new InMemoryPositionStore();
  store.upsert(ACCOUNT, leg('long-oct16-87000-c', '2026-10-16', 87_000, 1, 1_050));
  store.upsert(ACCOUNT, leg('short-oct30-85000-c', '2026-10-30', 85_000, -1, 3_031.95));
  return new PortfolioRuntime({
    accountId: ACCOUNT,
    store,
    markProvider: market.markProvider(),
    now: () => NOW,
    underlyingFilter: 'BTC',
  });
}

function assembleDiagonal(
  maxContextCharacters: number,
  userMemoryFacts?: PortfolioAssistantContext['userMemoryFacts'],
  positionFocus?: PositionLeg,
) {
  const runtime = diagonalRuntime();
  const computation = runtime.computeMetricsAt(0);
  if (computation.error != null) throw new Error(computation.error.message);
  return assemblePortfolioAssistantContext({
    positionFocus,
    source: 'manual',
    underlying: 'BTC',
    forwardDays: 0,
    nowMs: NOW,
    portfolioRef: 'pref_test',
    computation,
    legsWithMarks: runtime.legsWithMarks(),
    horizonScenarios: runtime.computeHorizonScenarios([0, 7], [-5, 0, 5]),
    marketFacts: { underlyings: [], unavailable: [] },
    tradeHistoryFacts: null,
    ...(userMemoryFacts !== undefined ? { userMemoryFacts } : {}),
    limitations: [],
    maxContextCharacters,
  });
}

function linearCurve(forwardDays: number): PortfolioPnlCurve {
  const points = Array.from({ length: 61 }, (_, index) => {
    const underlyingPriceUsd = 70_000 + index * 500.123;
    const expiryPnlUsd = index === 31 ? 9_999.999 : (index - 20) * 100.555;
    return {
      underlyingPriceUsd,
      nowPnlUsd: expiryPnlUsd / 2,
      forwardPnlUsd: forwardDays > 0 ? expiryPnlUsd / 3 : null,
      expiryPnlUsd,
    };
  });
  return {
    status: 'ok',
    underlying: 'BTC',
    currentSpotUsd: 84_000.004,
    breakEvenPricesUsd: [70_000 + 19.5 * 500.123],
    maxProfitUsd: null,
    maxLossUsd: -2_011.1,
    upsideBounded: false,
    downsideBounded: false,
    points,
    expiryBasis: 'common_expiry',
    riskWindows: [],
  };
}

describe('trimPayoffFacts', () => {
  it('keeps every third point plus breakeven neighbours and extrema, rounded and sorted', () => {
    const curve = linearCurve(0);
    const trimmed = trimPayoffFacts(curve, 0);
    const prices = trimmed.points.map((point) => point.underlyingPriceUsd);
    const priceAt = (index: number) =>
      Math.round((curve.points[index]?.underlyingPriceUsd ?? 0) * 100) / 100;

    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    expect(new Set(prices).size).toBe(prices.length);
    for (const index of [0, 3, 30, 60]) expect(prices).toContain(priceAt(index));
    expect(prices).toContain(priceAt(19));
    expect(prices).toContain(priceAt(20));
    expect(prices).toContain(priceAt(31));
    expect(trimmed.points.length).toBe(24);
    expect(
      trimmed.points.find((point) => point.underlyingPriceUsd === priceAt(31))?.expiryPnlUsd,
    ).toBe(10_000);
    expect(trimmed.points.every((point) => !('forwardPnlUsd' in point))).toBe(true);
    expect(trimmed.currentSpotUsd).toBe(84_000);
    expect(trimmed.maxLossUsd).toBe(-2_011.1);
  });

  it('keeps forward P&L when a forward horizon is set', () => {
    const trimmed = trimPayoffFacts(linearCurve(3), 3);
    expect(trimmed.points.every((point) => typeof point.forwardPnlUsd === 'number')).toBe(true);
  });
});

describe('buildRiskBudgetFacts', () => {
  const window = {
    from: '2026-10-07T12:00:00.000Z',
    until: '2026-10-16',
    liveLegIds: ['a', 'b'],
    netCallSize: 0,
    upsideUnbounded: false,
    lossAtZeroSpotUsd: 10.004,
    worstLossUsd: -18.054,
    worstLossSpotUsd: 87_000,
    bestProfitUsd: 1_981.954,
    bestProfitSpotUsd: 0,
    breakevenSpotsUsd: [83_012.4, 86_981.6],
  };

  it('rounds window payoff fields to cents and whole-dollar spots', () => {
    const [rounded] = buildRiskBudgetFacts({ status: 'ok', riskWindows: [window] }, []).riskWindows;
    expect(rounded).toMatchObject({
      bestProfitUsd: 1_981.95,
      bestProfitSpotUsd: 0,
      breakevenSpotsUsd: [83_012, 86_982],
    });
  });

  it('reports the lowest windowed loss when every window is bounded', () => {
    const facts = buildRiskBudgetFacts(
      { status: 'ok', riskWindows: [window, { ...window, until: '2026-10-30', worstLossUsd: -5 }] },
      [],
    );
    expect(facts.worstLossUsd).toBe(-18.05);
    expect(facts.unboundedAfter).toBeNull();
    expect(facts.note).toContain('2026-10-16');
  });

  it('flags unbounded windows and lists uncovered shorts', () => {
    const facts = buildRiskBudgetFacts(
      {
        status: 'ok',
        riskWindows: [
          window,
          {
            ...window,
            from: '2026-10-16',
            until: '2026-10-30',
            upsideUnbounded: true,
            worstLossUsd: null,
          },
        ],
      },
      [
        {
          legId: 'short',
          expiry: '2026-10-30',
          strike: 85_000,
          optionRight: 'call',
          size: 1,
          exposure: 'upside_unbounded',
        },
      ],
    );
    expect(facts.worstLossUsd).toBeNull();
    expect(facts.unboundedAfter).toBe('2026-10-16');
    expect(facts.uncoveredShorts).toEqual([
      { legId: 'short', expiry: '2026-10-30', strike: 85_000, right: 'call', size: 1 },
    ]);
  });

  it('says unknown, not unbounded, when windows are unavailable', () => {
    const facts = buildRiskBudgetFacts({ status: 'missing_marks', riskWindows: [] }, null);
    expect(facts.worstLossUsd).toBeNull();
    expect(facts.unboundedAfter).toBeNull();
    expect(facts.note).toContain('unknown');
  });
});

describe('shock facts', () => {
  const atm = [-20, -10, -5, 0, 5, 10, 20];
  const skew = [-0.5, -0.25, 0, 0.25, 0.5];
  const grid: ShockGridCell[][] = atm.map((atmShiftVolPts) =>
    skew.map((skewShiftPerLogK) => ({
      atmShiftVolPts,
      skewShiftPerLogK,
      totalPnlUsd: atmShiftVolPts * 10.123 + skewShiftPerLogK,
    })),
  );
  const meta = {
    totalLegs: 1,
    pricedLegs: 1,
    excludedLegIds: [],
    anchor: 'per_leg_forward' as const,
  };

  it('reshapes the grid into axis arrays and a rounded matrix', () => {
    const facts = toShockFacts(grid, meta);
    expect(facts?.rowsAtmShiftVolPts).toEqual(atm);
    expect(facts?.columnsSkewShiftPerLogK).toEqual(skew);
    expect(facts?.totalPnlUsd[0]?.[0]).toBe(-202.96);
    expect(toShockFacts([], meta)).toBeNull();
  });

  it('trims rows beyond ±10 vol points and columns beyond ±0.25 skew', () => {
    const facts = toShockFacts(grid, meta);
    if (facts == null) throw new Error('expected shock facts');
    const trimmed = trimShockFacts(facts);
    expect(trimmed.rowsAtmShiftVolPts).toEqual([-10, -5, 0, 5, 10]);
    expect(trimmed.columnsSkewShiftPerLogK).toEqual([-0.25, 0, 0.25]);
    expect(trimmed.totalPnlUsd).toHaveLength(5);
    expect(trimmed.totalPnlUsd[0]).toEqual([-101.48, -101.23, -100.98]);
  });
});

describe('assemblePortfolioAssistantContext', () => {
  it('keeps the selected position through compaction and rejects stale instrument identity', () => {
    const selected = leg('short-oct30-85000-c', '2026-10-30', 85000, 99, 1);
    const context = assembleDiagonal(100, null, selected);
    expect(context.positions[0]?.size).toBe(-1);
    expect(buildAssistantEvidence(context, 'This one?', [])).toMatchObject({
      focusedLegId: selected.legId,
      relevantLegIds: [selected.legId],
    });
    expect(() => assembleDiagonal(100, null, { ...selected, strike: 1 })).toThrow(
      'Selected position changed',
    );
    expect(() => assembleDiagonal(100, null, { ...selected, legId: 'unknown' })).toThrow(
      'Selected position changed',
    );
  });

  it('derives riskBudgetFacts from the engine for an uncovered diagonal', () => {
    const context = assembleDiagonal(160_000);
    expect(context.riskBudgetFacts.worstLossUsd).toBeNull();
    expect(context.riskBudgetFacts.unboundedAfter).toBe('2026-10-16');
    expect(context.riskBudgetFacts.uncoveredShorts).toEqual([
      {
        legId: 'short-oct30-85000-c',
        expiry: '2026-10-30',
        strike: 85_000,
        right: 'call',
        size: 1,
      },
    ]);
    expect(context.riskBudgetFacts.riskWindows.map((window) => window.until)).toEqual([
      '2026-10-16',
      '2026-10-30',
    ]);
    expect(context.riskBudgetFacts.riskWindows[1]?.upsideUnbounded).toBe(true);
    expect(context.payoffFacts).not.toHaveProperty('riskWindows');
    expect(context.payoffFacts.maxLossUsd).toBeNull();
    expect(context.shockFacts?.rowsAtmShiftVolPts).toHaveLength(9);
    expect(context.limitations).not.toContain(CONTEXT_COMPACTED_LIMITATION);
  });

  it('keeps riskBudgetFacts and toolHints through shock trimming and compaction', () => {
    const full = assembleDiagonal(160_000);
    const compacted = assembleDiagonal(1_000);
    expect(compacted.limitations).toContain(CONTEXT_COMPACTED_LIMITATION);
    expect(compacted.limitations.some((item) => item.startsWith('shockFacts keeps'))).toBe(true);
    expect(
      compacted.shockFacts?.columnsSkewShiftPerLogK.every((value) => Math.abs(value) <= 0.25),
    ).toBe(true);
    expect(compacted.riskBudgetFacts).toEqual(full.riskBudgetFacts);
    expect(compacted.toolHints).toEqual(full.toolHints);
  });

  it('lines the held risk windows up against the market and keeps them through compaction', () => {
    const context = assembleDiagonal(160_000);
    const facts = context.bookVsMarketFacts;
    expect(facts?.underlying).toBe('BTC');
    expect(facts?.expiryOutlook.map((outlook) => outlook.until)).toEqual([
      '2026-10-16',
      '2026-10-30',
    ]);
    expect(
      facts?.expiryOutlook.map((outlook) =>
        outlook.breakevens.map((breakeven) => breakeven.spotUsd),
      ),
    ).toEqual(
      context.riskBudgetFacts.riskWindows.map((window) => window.breakevenSpotsUsd.map(Math.round)),
    );
    // No term structure in this market, so the outlook cannot price a move.
    expect(facts?.expiryOutlook[0]?.expectedRangeUsd).toBeNull();
    expect(facts?.gammaLevels).toBeNull();
    expect(assembleDiagonal(1_000).bookVsMarketFacts).toEqual(facts);
  });

  it('carries the user memory through compaction and defaults to none', () => {
    const memory = {
      items: [{ category: 'risk_budget' as const, text: 'Max loss per trade is $2,000.' }],
      updatedAt: '2026-10-01T00:00:00.000Z',
    };
    expect(assembleDiagonal(160_000).userMemoryFacts).toBeNull();
    expect(assembleDiagonal(160_000, memory).userMemoryFacts).toEqual(memory);
    expect(assembleDiagonal(1_000, memory).userMemoryFacts).toEqual(memory);
  });

  it('names the tools that accept portfolioRef', () => {
    const hints = PORTFOLIO_ASSISTANT_TOOL_HINTS.join('\n');
    expect(hints).toContain('oggregator_evaluate_structure');
    expect(hints).toContain('oggregator_structure_search');
    expect(hints).toContain('portfolioRef');
  });
});

describe('PortfolioAssistantContextBuilder', () => {
  beforeEach(() => {
    vi.mocked(services.getOrCreatePortfolioRuntime).mockReturnValue(diagonalRuntime());
  });

  function historyLedger(
    summary: Partial<ExchangeTradeSummary> = {},
    trades: PersistedExchangeTrade[] = [],
  ): ExchangePortfolioLedgerStore {
    const noop = new NoopExchangePortfolioLedgerStore();
    return {
      enabled: true,
      loadPositions: noop.loadPositions,
      replacePositions: noop.replacePositions,
      upsertTrades: noop.upsertTrades,
      dispose: noop.dispose,
      loadTrades: vi.fn(async () => trades),
      loadTradeSummary: vi.fn(async () => ({
        ...(await noop.loadTradeSummary(ACCOUNT, 'paradex')),
        ...summary,
      })),
    };
  }

  it('audits all recorded Paradex BTC fills independently of the bounded list and cached accounting', async () => {
    const first = NOW - 80 * 86_400_000;
    const trades: PersistedExchangeTrade[] = Array.from({ length: 101 }, (_, index) => ({
      tradeId: `fill-${index}`,
      orderId: 'order',
      groupId: null,
      instrumentName: 'BTC-USD-30OCT26-85000-C',
      underlying: 'BTC',
      expiry: '2026-10-30',
      strike: 85_000,
      optionRight: 'call',
      direction: 'sell',
      amount: 1,
      priceUsd: 100,
      feeUsd: null,
      realizedPnlUsd: null,
      liquidityRole: null,
      timestampMs: NOW - index * 1000,
    }));
    const ledger = historyLedger(
      {
        tradeCount: 250,
        grossBuyPremiumUsd: 1000,
        grossSellPremiumUsd: 5000,
        knownFeesUsd: 12.34,
        realizedPnlUsd: null,
        fillsWithoutFee: 200,
        fillsWithoutRealizedPnl: 250,
        historyFromMs: first,
        lastTradeAtMs: NOW,
        lastSyncedAtMs: NOW - 60_000,
      },
      trades,
    );
    const builder = new PortfolioAssistantContextBuilder(
      readPortfolioAssistantConfiguration({}),
      null,
      ledger,
      () => NOW,
      new PortfolioRefStore(),
      () => true,
      null,
      () => 'mainnet',
      () => 'scoped-paradex-wallet',
      null,
      () => NOW,
    );
    const context = await builder.buildPortfolioAssistantContext({
      accountId: ACCOUNT,
      source: 'paradex',
      underlying: 'BTC',
      forwardDays: 0,
      question:
        'Audit my available trading history: report the recorded trade count, earliest recorded trade, last sync, number of fills included in this answer, and any missing coverage. Then analyze my fees and realized P&L, separating recent fills from totals over recorded history.',
    });
    expect(ledger.loadTrades).toHaveBeenCalledWith('scoped-paradex-wallet', 'paradex', 101, 'BTC');
    expect(ledger.loadTradeSummary).toHaveBeenCalledWith('scoped-paradex-wallet', 'paradex', 'BTC');
    expect(context.contextSelection?.intent).toBe('accounting');
    expect(context.horizonScenarios).toBeNull();
    expect(context.marketFacts.underlyings).toEqual([]);
    expect(context.tradeHistoryFacts?.trades).toHaveLength(100);
    expect(context.tradeHistoryFacts?.truncated).toBe(true);
    expect(context.historyAuditFacts).toMatchObject({
      status: 'available',
      recordedFillCount: 250,
      includedFillCount: 100,
      firstFillAt: new Date(first).toISOString(),
      lastFillAt: new Date(NOW).toISOString(),
      lastSyncedAt: new Date(NOW - 60_000).toISOString(),
      lastCheckedAt: new Date(NOW).toISOString(),
      feesUsd: 12.34,
      realizedPnlUsd: null,
      fillsWithoutRealizedPnl: 250,
    });
    const compact = compactPortfolioAssistantContext(context, []);
    expect(compact.historyAuditFacts).toEqual({
      ...context.historyAuditFacts,
      includedFillCount: 30,
    });
    const evidence = buildAssistantEvidence(compact, 'Audit my history', []);
    expect(evidence.historyAudit).toEqual(compact.historyAuditFacts);
    expect(JSON.stringify(evidence)).not.toContain('scoped-paradex-wallet');
  });

  it.each([
    ['empty', true, true, NOW],
    ['not_synced', true, true, null],
    ['disabled', false, true, null],
    ['testnet', true, false, null],
    ['failed', true, true, NOW],
  ] as const)('reports %s history without inventing totals', async (status, enabled, matches, syncedAt) => {
    const ledger = historyLedger({ lastSyncedAtMs: syncedAt });
    const scopedLedger = { ...ledger, enabled };
    if (status === 'failed') vi.mocked(ledger.loadTrades).mockRejectedValue(new Error('offline'));
    const builder = new PortfolioAssistantContextBuilder(
      readPortfolioAssistantConfiguration({}),
      null,
      scopedLedger,
      () => NOW,
      new PortfolioRefStore(),
      () => matches,
    );
    const context = await builder.buildPortfolioAssistantContext({
      accountId: ACCOUNT,
      source: 'paradex',
      underlying: 'BTC',
      forwardDays: 0,
      question: 'Audit my trading history',
    });
    expect(context.historyAuditFacts).toMatchObject({
      status,
      includedFillCount: 0,
      feesUsd: null,
      realizedPnlUsd: null,
    });
    expect(context.historyAuditFacts?.recordedFillCount).toBe(status === 'empty' ? 0 : null);
    if (!enabled || !matches) expect(ledger.loadTrades).not.toHaveBeenCalled();
  });

  it('mints a resolvable portfolioRef and attaches riskBudgetFacts', async () => {
    const refs = new PortfolioRefStore({ now: () => NOW });
    const builder = new PortfolioAssistantContextBuilder(
      readPortfolioAssistantConfiguration({}),
      null,
      null,
      () => NOW,
      refs,
    );
    const context = await builder.buildPortfolioAssistantContext({
      accountId: ACCOUNT,
      source: 'manual',
      underlying: 'BTC',
      forwardDays: 0,
    });
    const resolved = refs.resolve(context.portfolioRef);
    expect(resolved.ok && resolved.scope.accountId).toBe(ACCOUNT);
    expect(context.toolHints).toEqual([...PORTFOLIO_ASSISTANT_TOOL_HINTS]);
    expect(context.riskBudgetFacts.uncoveredShorts.map((short) => short.legId)).toEqual([
      'short-oct30-85000-c',
    ]);
  });

  it('attaches Paradex account margin without inventing a cash ledger or Thalex settlement rules', async () => {
    const builder = new PortfolioAssistantContextBuilder(
      readPortfolioAssistantConfiguration({}),
      null,
      null,
      () => NOW,
      new PortfolioRefStore({ now: () => NOW }),
      () => true,
      null,
      () => 'testnet',
      (accountId) => accountId,
      async () => ({
        equityUsd: 1000,
        freeCollateralUsd: 600,
        initialMarginUsd: 400,
        maintenanceMarginUsd: 180,
        settlementAsset: 'USDC',
        updatedAt: NOW,
        fetchedAt: NOW,
        totalCollateralUsd: 900,
        venueAccount: '0xabc',
        environment: 'test',
      }),
    );
    const context = await builder.buildPortfolioAssistantContext({
      accountId: ACCOUNT,
      source: 'paradex',
      underlying: 'BTC',
      forwardDays: 0,
    });
    expect(context.accountEquityFacts).toMatchObject({
      venue: 'paradex',
      network: 'testnet',
      venueAccount: '0xabc',
      equityUsd: 1000,
      totalCollateralUsd: 900,
      requiredMarginUsd: 400,
      maintenanceMarginUsd: 180,
      cashUsd: null,
      transactions: [],
    });
    expect(context.limitations.join(' ')).toContain('hypothetical-order margin');
  });

  it('skips market, ledger and horizon work for a narrow exposure question', async () => {
    const runtime = diagonalRuntime();
    vi.mocked(services.getOrCreatePortfolioRuntime).mockReturnValue(runtime);
    const scenarios = vi.spyOn(runtime, 'computeHorizonScenarios');
    const marketOverview = vi.fn();
    const fetchAccountLedger = vi.fn();
    const builder = new PortfolioAssistantContextBuilder(
      readPortfolioAssistantConfiguration({}),
      { marketOverview } as unknown as AssistantMarketDataReader,
      null,
      () => NOW,
      new PortfolioRefStore({ now: () => NOW }),
      () => true,
      { fetchAccountLedger },
    );
    const context = await builder.buildPortfolioAssistantContext({
      accountId: ACCOUNT,
      source: 'thalex',
      underlying: 'BTC',
      forwardDays: 7,
      question: 'Which expiry has the most negative theta?',
    });
    expect(marketOverview).not.toHaveBeenCalled();
    expect(fetchAccountLedger).not.toHaveBeenCalled();
    expect(scenarios).not.toHaveBeenCalled();
    expect(context.expiryFacts).toHaveLength(2);
    expect(context.riskBudgetFacts.unboundedAfter).toBe('2026-10-16');
    expect(context.contextSelection?.intent).toBe('exposure');
    expect(context.limitations).not.toContain('Multi-horizon scenarios could not be computed.');
  });
});

function thalexLedger(transactionCount = 1): ThalexAccountLedger {
  return {
    equity: {
      cash: [{ asset: 'USDC', balance: 165.123456789, indexPriceUsd: 1, valueUsd: 165.123456789 }],
      cashUsd: 165.123456789,
      equityUsd: 206.074456789,
      unrealisedPnlUsd: 0,
      sessionRealisedPnlUsd: 40.951,
      marginUsd: 165.12,
      requiredMarginUsd: 0,
      remainingMarginUsd: 165.12,
      updatedAt: NOW,
    },
    transactions: Array.from({ length: transactionCount }, (_, index) => ({
      ts: NOW - index * 60_000,
      type: 'session settlement',
      asset: 'USDC',
      amount: -1.5,
      instrument: 'BTC-23OCT26-88000-P',
      balanceAfter: 165.12,
      description: 'x'.repeat(400),
    })),
    equityHistory: [
      { ts: NOW - 86_400_000, equityUsd: 184.004 },
      { ts: NOW, equityUsd: 165.123 },
    ],
  };
}

describe('buildAccountEquityFacts', () => {
  it('gives the equity breakdown, daily equity and cash ledger', () => {
    const facts = buildAccountEquityFacts(thalexLedger(), 'mainnet');
    expect(facts.equityUsd).toBe(206.07);
    expect(facts.sessionRealisedPnlUsd).toBe(40.95);
    expect(facts.cash[0]?.balance).toBe(165.12345679);
    expect(facts.dailyEquity.map((point) => point.equityUsd)).toEqual([184, 165.12]);
    expect(facts.transactions[0]).toMatchObject({
      type: 'session settlement',
      amount: -1.5,
      balanceAfter: 165.12,
    });
    expect(facts.transactions[0]?.description).toHaveLength(160);
    expect(facts.basis).toContain('sessionRealisedPnlUsd');
  });

  it('caps the listed transactions and flags truncation', () => {
    const facts = buildAccountEquityFacts(thalexLedger(5), 'testnet', 3);
    expect(facts.transactions).toHaveLength(3);
    expect(facts.transactionsTruncated).toBe(true);
    expect(facts.network).toBe('testnet');
  });
});

describe('PortfolioAssistantContextBuilder account equity', () => {
  beforeEach(() => {
    vi.mocked(services.getOrCreatePortfolioRuntime).mockReturnValue(diagonalRuntime());
  });

  function builderWith(
    fetchAccountLedger: (accountId: string, fromMs: number) => Promise<unknown>,
  ) {
    return new PortfolioAssistantContextBuilder(
      readPortfolioAssistantConfiguration({}),
      null,
      null,
      () => NOW,
      new PortfolioRefStore({ now: () => NOW }),
      () => true,
      { fetchAccountLedger: fetchAccountLedger as never },
    );
  }

  it('attaches Thalex account equity for a thalex book', async () => {
    const fetchAccountLedger = vi.fn(async () => ({
      ledger: thalexLedger(),
      network: 'mainnet' as const,
    }));
    const context = await builderWith(fetchAccountLedger).buildPortfolioAssistantContext({
      accountId: ACCOUNT,
      source: 'thalex',
      underlying: 'BTC',
      forwardDays: 0,
    });
    expect(fetchAccountLedger).toHaveBeenCalledWith(ACCOUNT, NOW - 14 * 86_400_000);
    expect(context.accountEquityFacts?.equityUsd).toBe(206.07);
  });

  it('skips other sources and names a failed load', async () => {
    const manual = await builderWith(vi.fn()).buildPortfolioAssistantContext({
      accountId: ACCOUNT,
      source: 'manual',
      underlying: 'BTC',
      forwardDays: 0,
    });
    expect(manual.accountEquityFacts).toBeNull();

    const failed = await builderWith(
      vi.fn(async () => Promise.reject(new Error('down'))),
    ).buildPortfolioAssistantContext({
      accountId: ACCOUNT,
      source: 'thalex',
      underlying: 'BTC',
      forwardDays: 0,
    });
    expect(failed.accountEquityFacts).toBeNull();
    expect(failed.limitations).toContain(
      'Thalex account equity and cash transactions could not be loaded.',
    );
  });
});
