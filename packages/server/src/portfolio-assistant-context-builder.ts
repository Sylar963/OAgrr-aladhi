import {
  buildPortfolioAssistantRiskFacts,
  findUncoveredShorts,
  type MarkContext,
  type PortfolioAssistantPositionFact,
  type PortfolioHorizonScenarios,
  type PortfolioMetricsComputation,
  type PortfolioRiskContributor,
  type PositionLeg,
  rankPortfolioRiskContributors,
  type ThalexAccountLedger,
  type UncoveredShort,
} from '@oggregator/core';
import type {
  ExchangePortfolioLedgerStore,
  ExchangePortfolioVenue,
  PersistedExchangeTrade,
} from '@oggregator/db';
import type {
  PortfolioAssistantIntent,
  AssistantPositionFocus,
  PortfolioAssistantHistoryAudit,
  PortfolioAssistantProgress,
  PortfolioAssistantComparison,
  BreakEvenIvRow,
  ExpiryBucketRow,
  ExpiryRiskWindow,
  PortfolioAccounting,
  PortfolioPnlCurve,
  PortfolioPnlPoint,
  PortfolioSource,
  ParadexAccountSummary,
  PortfolioTotals,
  ShockGridCell,
  ShockGridMeta,
  StrategyGroup,
  VegaByStrikeRow,
} from '@oggregator/protocol';
import {
  selectAssistantContextPolicy,
  type AssistantContextPolicy,
} from './portfolio-assistant-context-policy.js';
import type { CompactChain, CompactSurface } from './assistant-market/market-data-compaction.js';
import type { AssistantMarketDataReader } from './assistant-market/market-data-reader.js';
import { PortfolioRefStore } from './assistant-market/portfolio-ref.js';
import type { PortfolioAssistantStructureSearchFacts } from './assistant-market/structure-search-prefetch.js';
import type { PortfolioAssistantConfiguration } from './portfolio-assistant-configuration.js';
import type { PortfolioAssistantUserMemoryFacts } from './portfolio-assistant-memory.js';
import {
  buildBookVsMarketFacts,
  compactLevelInputs,
  type PortfolioAssistantBookVsMarketFacts,
  type PortfolioAssistantLevelInputs,
} from './portfolio-assistant-levels.js';
import { PortfolioAssistantServiceError } from './portfolio-assistant-model-gateway.js';
import { bootstrapPortfolioForAccount, getOrCreatePortfolioRuntime } from './portfolio-services.js';

export interface PortfolioAssistantHeadline {
  asOf: string;
  underlying: string | null;
  spotUsd: number | null;
  unrealizedPnlUsd: number | null;
  netDeltaCoin: number | null;
  netThetaUsd: number | null;
  netVegaUsd: number | null;
  openLegCount: number;
  nearestExpiry: string | null;
}

export interface PortfolioAssistantUnderlyingMarketFacts {
  underlying: string;
  overview: Record<string, unknown> | null;
  termStructure: CompactSurface | null;
  heldExpiryChains: Array<CompactChain & { units: string }>;
}

export interface PortfolioAssistantMarketFacts {
  underlyings: PortfolioAssistantUnderlyingMarketFacts[];
  unavailable: string[];
}

export interface PortfolioAssistantTradeFact {
  tradedAt: string;
  instrument: string;
  side: 'buy' | 'sell';
  amount: number;
  priceUsd: number;
  premiumUsd: number;
  feeUsd: number | null;
  realizedPnlUsd: number | null;
  liquidityRole: 'maker' | 'taker' | null;
  orderId: string | null;
}

export interface PortfolioAssistantTradeInstrumentTotals {
  instrument: string;
  fills: number;
  /** Bought minus sold contracts over the listed fills. */
  netAmount: number;
  feesUsd: number;
  premiumBoughtUsd: number;
  premiumSoldUsd: number;
  /** Null when no listed fill of the instrument reports realized PnL. */
  realizedPnlUsd: number | null;
  fillsWithoutRealizedPnl: number;
}

/** Deterministic sums over `trades` exactly as listed; not lifetime figures. */
export interface PortfolioAssistantTradeTotals {
  scope: string;
  fillCount: number;
  firstFillAt: string | null;
  lastFillAt: string | null;
  feesUsd: number;
  fillsWithoutFee: number;
  premiumBoughtUsd: number;
  premiumSoldUsd: number;
  /** Premium bought minus premium sold. */
  netPremiumPaidUsd: number;
  /** Null when no listed fill reports realized PnL. */
  realizedPnlUsd: number | null;
  fillsWithRealizedPnl: number;
  fillsWithoutRealizedPnl: number;
  /** Fees over the newest N listed fills. */
  recentFees: Array<{ fills: number; feesUsd: number; fillsWithoutFee: number }>;
  byInstrument: PortfolioAssistantTradeInstrumentTotals[];
  instrumentsOmitted: number;
}

export interface PortfolioAssistantTradeHistoryFacts {
  venue: ExchangePortfolioVenue;
  underlying: string | null;
  trades: PortfolioAssistantTradeFact[];
  truncated: boolean;
  totals: PortfolioAssistantTradeTotals;
}

export type PortfolioAssistantPayoffPoint = Omit<PortfolioPnlPoint, 'forwardPnlUsd'> & {
  forwardPnlUsd?: number | null;
};

export interface PortfolioAssistantPayoffFacts
  extends Omit<PortfolioPnlCurve, 'points' | 'riskWindows'> {
  points: PortfolioAssistantPayoffPoint[];
}

export interface PortfolioAssistantUncoveredShort {
  legId: string;
  expiry: string;
  strike: number;
  right: 'call' | 'put';
  size: number;
}

export interface PortfolioAssistantRiskBudgetFacts {
  riskWindows: ExpiryRiskWindow[];
  /** Lowest entry-relative P&L across expiry windows; null when unbounded or unavailable (see note). */
  worstLossUsd: number | null;
  unboundedAfter: string | null;
  uncoveredShorts: PortfolioAssistantUncoveredShort[];
  note: string;
}

/** Vol-shock P&L matrix: totalPnlUsd[row][column] follows the two axis arrays. */
export interface PortfolioAssistantShockFacts {
  rowsAtmShiftVolPts: number[];
  columnsSkewShiftPerLogK: number[];
  totalPnlUsd: number[][];
  meta: ShockGridMeta;
}

export interface PortfolioAssistantCashTransactionFact {
  at: string;
  type: string | null;
  asset: string;
  amount: number;
  instrument: string | null;
  balanceAfter: number | null;
  description: string | null;
}

export interface PortfolioAssistantAccountEquityFacts {
  venue: 'thalex' | 'paradex';
  venueAccount?: string | undefined;
  maintenanceMarginUsd?: number | null | undefined;
  totalCollateralUsd?: number | null | undefined;
  network: 'mainnet' | 'testnet';
  asOf: string;
  basis: string;
  equityUsd: number;
  cashUsd: number | null;
  unrealisedPnlUsd: number | null;
  sessionRealisedPnlUsd: number | null;
  marginUsd: number | null;
  requiredMarginUsd: number | null;
  remainingMarginUsd: number | null;
  cash: Array<{
    asset: string;
    balance: number;
    indexPriceUsd: number | null;
    valueUsd: number | null;
  }>;
  /** Cash right after each 08:00 UTC settlement, oldest first, ending with the live equity. */
  dailyEquity: Array<{ at: string; equityUsd: number }>;
  /** Cash ledger entries in the window, newest first. */
  transactions: PortfolioAssistantCashTransactionFact[];
  transactionsTruncated: boolean;
  windowDays: number;
}

export interface PortfolioAssistantAccountLedgerReader {
  fetchAccountLedger(
    accountId: string,
    fromMs: number,
  ): Promise<{ ledger: ThalexAccountLedger; network: 'mainnet' | 'testnet' } | null>;
}

export interface PortfolioAssistantContext {
  reviewComparison?: PortfolioAssistantComparison | null;
  network?: 'mainnet' | 'testnet' | null;
  focusedLegId?: string;
  markTimestamps?: Record<string, number>;
  contextSelection?: { intent: PortfolioAssistantIntent; omittedSections: string[] };
  headline: PortfolioAssistantHeadline;
  schemaVersion: 1;
  source: PortfolioSource;
  underlying: string | null;
  /** Opaque, 15-minute server-side handle to this book for the tools named in toolHints. */
  portfolioRef: string;
  toolHints: string[];
  riskBudgetFacts: PortfolioAssistantRiskBudgetFacts;
  forwardDays: number;
  generatedAt: number;
  dataFreshness: {
    state: 'fresh' | 'stale' | 'partial';
    staleAfterMs: number;
    explanation: string | null;
  };
  positions: PortfolioAssistantPositionFact[];
  totals: PortfolioTotals | null;
  expiryFacts: ExpiryBucketRow[];
  strikeFacts: VegaByStrikeRow[];
  strategyFacts: StrategyGroup[];
  breakEvenFacts: BreakEvenIvRow[];
  payoffFacts: PortfolioAssistantPayoffFacts;
  horizonScenarios: PortfolioHorizonScenarios | null;
  marketFacts: PortfolioAssistantMarketFacts;
  shockFacts: PortfolioAssistantShockFacts | null;
  accountingFacts: PortfolioAccounting | null;
  tradeHistoryFacts: PortfolioAssistantTradeHistoryFacts | null;
  historyAuditFacts?: PortfolioAssistantHistoryAudit | undefined;
  /** Venue account equity, cash holdings, margin and the cash ledger; null when the source has none. */
  accountEquityFacts: PortfolioAssistantAccountEquityFacts | null;
  /** Durable preferences of the asking user only; null when nothing is remembered. */
  userMemoryFacts: PortfolioAssistantUserMemoryFacts | null;
  /** Held expiries against market-implied moves, dealer-gamma, traded-price and OI levels; null for mixed books. */
  bookVsMarketFacts: PortfolioAssistantBookVsMarketFacts | null;
  /** Set per question when it reads as a view plus a book-wide budget. */
  structureSearchFacts?: PortfolioAssistantStructureSearchFacts | null;
  topContributors: Record<
    'delta' | 'gamma' | 'vega' | 'theta' | 'vanna' | 'volga',
    PortfolioRiskContributor[]
  >;
  limitations: string[];
}

export interface BuildPortfolioAssistantContextInput {
  accountId: string;
  source: PortfolioSource;
  underlying: string | null;
  forwardDays: number;
  userMemoryFacts?: PortfolioAssistantUserMemoryFacts | null;
  question?: string;
  positionFocus?: AssistantPositionFocus | undefined;
  previousIntent?: PortfolioAssistantIntent;
  onProgress?: (stage: PortfolioAssistantProgress) => void;
}

const STALE_AFTER_MS = 30_000;
export const SCENARIO_HORIZONS_DAYS = [0, 1, 3, 5, 7, 10, 14, 21, 30];
export const SCENARIO_SPOT_MOVES_PCT = [-10, -5, -2, 0, 2, 5, 10];
const MARKET_UNDERLYING_LIMIT = 2;
const MARKET_EXPIRY_LIMIT = 4;
const CHAIN_STRIKE_BAND = 0.15;
const COMPACT_CHAIN_STRIKE_BAND = 0.07;
const CHAIN_BOTH_SIDES_BAND = 0.02;
const TERM_STRUCTURE_EXPIRY_LIMIT = 12;
const PRICE_LEVEL_LOOKBACK_DAYS = 365;
export const TRADE_CONTEXT_LIMIT = 100;
const COMPACT_TRADE_CONTEXT_LIMIT = 30;
const PAYOFF_POINT_STRIDE = 3;
export const ACCOUNT_LEDGER_WINDOW_DAYS = 14;
export const ACCOUNT_TRANSACTION_LIMIT = 60;
const COMPACT_ACCOUNT_TRANSACTION_LIMIT = 20;
const DESCRIPTION_MAX_CHARS = 160;
const DAY_MS = 86_400_000;
const ACCOUNT_EQUITY_BASIS =
  "equityUsd = cashUsd + unrealisedPnlUsd + sessionRealisedPnlUsd, the same formula as the portfolio equity chart. Both P&L terms are unsettled: they reach cash at the 08:00 UTC session settlement transaction, so a close mid-session moves its gain from unrealisedPnlUsd to sessionRealisedPnlUsd and equityUsd stays put. cashUsd values non-stable assets at today's index. marginUsd is Thalex's own margin figure (collateral after collateral factors plus unsettled P&L).";
const SHOCK_TRIM_BUDGET_SHARE = 0.6;
const SHOCK_MAX_ATM_SHIFT_VOL_PTS = 10;
const SHOCK_MAX_SKEW_SHIFT_PER_LOG_K = 0.25;

export const CONTEXT_COMPACTED_LIMITATION =
  'Context was compacted deterministically to fit the model input limit.';

export const PORTFOLIO_ASSISTANT_TOOL_HINTS: readonly string[] = [
  'oggregator_evaluate_structure and oggregator_structure_search accept portfolioRef; no other tool does.',
  'oggregator_evaluate_structure with portfolioRef: price proposed legs together with this book (cost, fees, worst loss per expiry window, budget fit). Use it before quoting any combined max loss.',
  'oggregator_structure_search with portfolioRef: find trades for a view within a book-wide maxTotalRiskUsd; view hedge_held_shorts covers riskBudgetFacts.uncoveredShorts. When this book is unbounded or over the budget, bearish, bullish and long_vol results are packages: a repair of the book plus the view trade.',
  'oggregator_preview_thalex_margin with portfolioRef: Thalex mainnet required margin with a hypothetical order inserted (1-4 option legs). This is distinct from expiry payoff and guaranteed post-fill margin relief.',
];

function isLedgerVenue(source: PortfolioSource): source is ExchangePortfolioVenue {
  return source === 'thalex' || source === 'derive' || source === 'paradex';
}

const TRADE_TOTALS_SCOPE =
  'Sums over the fills listed in trades only (newest first), not lifetime figures; accountingFacts totals cover the recorded history, which may be incomplete. Null fees and null realized PnL are excluded from the sums and counted separately.';
const RECENT_FEE_WINDOWS = [5, 10, 20];
const TRADE_TOTALS_INSTRUMENT_LIMIT = 10;

function sumCents(values: number[]): number {
  return roundCents(values.reduce((total, value) => total + value, 0));
}

function feeSummary(trades: PortfolioAssistantTradeFact[]) {
  return {
    feesUsd: sumCents(trades.flatMap((trade) => trade.feeUsd ?? [])),
    fillsWithoutFee: trades.filter((trade) => trade.feeUsd == null).length,
  };
}

function premiumSummary(trades: PortfolioAssistantTradeFact[]) {
  const reported = trades.flatMap((trade) => trade.realizedPnlUsd ?? []);
  return {
    premiumBoughtUsd: sumCents(
      trades.filter((trade) => trade.side === 'buy').map((trade) => trade.premiumUsd),
    ),
    premiumSoldUsd: sumCents(
      trades.filter((trade) => trade.side === 'sell').map((trade) => trade.premiumUsd),
    ),
    realizedPnlUsd: reported.length === 0 ? null : sumCents(reported),
    fillsWithRealizedPnl: reported.length,
    fillsWithoutRealizedPnl: trades.length - reported.length,
  };
}

export function summarizeTradeFacts(
  trades: PortfolioAssistantTradeFact[],
): PortfolioAssistantTradeTotals {
  const premiums = premiumSummary(trades);
  const times = trades.map((trade) => trade.tradedAt).sort();
  const groups = new Map<string, PortfolioAssistantTradeFact[]>();
  for (const trade of trades)
    groups.set(trade.instrument, [...(groups.get(trade.instrument) ?? []), trade]);
  const byInstrument = [...groups.entries()]
    .map(([instrument, fills]) => {
      const summary = premiumSummary(fills);
      return {
        instrument,
        fills: fills.length,
        netAmount:
          Math.round(
            fills.reduce(
              (sum, fill) => sum + (fill.side === 'buy' ? fill.amount : -fill.amount),
              0,
            ) * 1e8,
          ) / 1e8,
        feesUsd: feeSummary(fills).feesUsd,
        premiumBoughtUsd: summary.premiumBoughtUsd,
        premiumSoldUsd: summary.premiumSoldUsd,
        realizedPnlUsd: summary.realizedPnlUsd,
        fillsWithoutRealizedPnl: summary.fillsWithoutRealizedPnl,
      };
    })
    .sort(
      (left, right) =>
        right.fills - left.fills ||
        right.premiumBoughtUsd +
          right.premiumSoldUsd -
          (left.premiumBoughtUsd + left.premiumSoldUsd) ||
        left.instrument.localeCompare(right.instrument),
    );
  return {
    scope: TRADE_TOTALS_SCOPE,
    fillCount: trades.length,
    firstFillAt: times[0] ?? null,
    lastFillAt: times.at(-1) ?? null,
    ...feeSummary(trades),
    premiumBoughtUsd: premiums.premiumBoughtUsd,
    premiumSoldUsd: premiums.premiumSoldUsd,
    netPremiumPaidUsd: roundCents(premiums.premiumBoughtUsd - premiums.premiumSoldUsd),
    realizedPnlUsd: premiums.realizedPnlUsd,
    fillsWithRealizedPnl: premiums.fillsWithRealizedPnl,
    fillsWithoutRealizedPnl: premiums.fillsWithoutRealizedPnl,
    recentFees: RECENT_FEE_WINDOWS.filter((fills) => fills < trades.length).map((fills) => ({
      fills,
      ...feeSummary(trades.slice(0, fills)),
    })),
    byInstrument: byInstrument.slice(0, TRADE_TOTALS_INSTRUMENT_LIMIT),
    instrumentsOmitted: Math.max(0, byInstrument.length - TRADE_TOTALS_INSTRUMENT_LIMIT),
  };
}

export function buildTradeHistoryFacts(
  venue: ExchangePortfolioVenue,
  trades: PersistedExchangeTrade[],
  underlying: string | null,
  limit: number,
): PortfolioAssistantTradeHistoryFacts {
  const matching = trades
    .filter((trade) => underlying == null || trade.underlying === underlying)
    .sort((a, b) => b.timestampMs - a.timestampMs);
  const listed: PortfolioAssistantTradeFact[] = matching.slice(0, limit).map((trade) => ({
    tradedAt: new Date(trade.timestampMs).toISOString(),
    instrument: trade.instrumentName,
    side: trade.direction,
    amount: trade.amount,
    priceUsd: roundCents(trade.priceUsd),
    premiumUsd: roundCents(trade.priceUsd * trade.amount),
    feeUsd: trade.feeUsd == null ? null : roundCents(trade.feeUsd),
    realizedPnlUsd: trade.realizedPnlUsd == null ? null : roundCents(trade.realizedPnlUsd),
    liquidityRole: trade.liquidityRole,
    orderId: trade.orderId,
  }));
  return {
    venue,
    underlying,
    trades: listed,
    truncated: matching.length > limit,
    totals: summarizeTradeFacts(listed),
  };
}

function narrowChain(
  chain: CompactChain & { units: string },
  band: number,
  heldStrikes: Set<number>,
): CompactChain & { units: string } {
  const reference = chain.stats.forwardPriceUsd ?? chain.stats.indexPriceUsd;
  if (reference == null) return chain;
  const rows = chain.rows.filter(
    (row) => heldStrikes.has(row.strike) || Math.abs(row.strike / reference - 1) <= band,
  );
  return {
    ...chain,
    strikeFilter: { minStrike: reference * (1 - band), maxStrike: reference * (1 + band) },
    strikesReturned: new Set(rows.map((row) => row.strike)).size,
    rows,
  };
}

// In-the-money rows mirror the out-of-the-money side through put-call parity, so beyond the
// ATM band only the out-of-the-money side is kept; held strikes keep both sides.
function outOfTheMoneyChain(
  chain: CompactChain & { units: string },
  heldStrikes: Set<number>,
): CompactChain & { units: string } {
  const reference = chain.stats.forwardPriceUsd ?? chain.stats.indexPriceUsd;
  if (reference == null) return chain;
  const rows = chain.rows.filter(
    (row) =>
      heldStrikes.has(row.strike) ||
      Math.abs(row.strike / reference - 1) <= CHAIN_BOTH_SIDES_BAND ||
      (row.side === 'call' ? row.strike > reference : row.strike < reference),
  );
  return { ...chain, strikesReturned: new Set(rows.map((row) => row.strike)).size, rows };
}

function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundAmount(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

export function buildAccountEquityFacts(
  ledger: ThalexAccountLedger,
  network: 'mainnet' | 'testnet',
  limit: number = ACCOUNT_TRANSACTION_LIMIT,
): PortfolioAssistantAccountEquityFacts {
  const { equity } = ledger;
  const nullableCents = (value: number | null) => (value == null ? null : roundCents(value));
  return {
    venue: 'thalex',
    network,
    asOf: new Date(equity.updatedAt).toISOString(),
    basis: ACCOUNT_EQUITY_BASIS,
    equityUsd: roundCents(equity.equityUsd),
    cashUsd: roundCents(equity.cashUsd),
    unrealisedPnlUsd: roundCents(equity.unrealisedPnlUsd),
    sessionRealisedPnlUsd: nullableCents(equity.sessionRealisedPnlUsd),
    marginUsd: nullableCents(equity.marginUsd),
    requiredMarginUsd: nullableCents(equity.requiredMarginUsd),
    remainingMarginUsd: nullableCents(equity.remainingMarginUsd),
    cash: equity.cash.map((row) => ({
      asset: row.asset,
      balance: roundAmount(row.balance),
      indexPriceUsd: nullableCents(row.indexPriceUsd),
      valueUsd: nullableCents(row.valueUsd),
    })),
    dailyEquity: ledger.equityHistory.map((point) => ({
      at: new Date(point.ts).toISOString(),
      equityUsd: roundCents(point.equityUsd),
    })),
    transactions: ledger.transactions.slice(0, limit).map((tx) => ({
      at: new Date(tx.ts).toISOString(),
      type: tx.type,
      asset: tx.asset,
      amount: roundAmount(tx.amount),
      instrument: tx.instrument,
      balanceAfter: tx.balanceAfter == null ? null : roundAmount(tx.balanceAfter),
      description: tx.description == null ? null : tx.description.slice(0, DESCRIPTION_MAX_CHARS),
    })),
    transactionsTruncated: ledger.transactions.length > limit,
    windowDays: ACCOUNT_LEDGER_WINDOW_DAYS,
  };
}

function compactHorizonScenarios(
  scenarios: PortfolioHorizonScenarios | null,
): PortfolioHorizonScenarios | null {
  if (scenarios == null) return null;
  return {
    ...scenarios,
    cells: scenarios.cells.map((cell) => ({
      ...cell,
      spotUsd: roundCents(cell.spotUsd),
      pnlUsd: roundCents(cell.pnlUsd),
      pnlByExpiryUsd: Object.fromEntries(
        Object.entries(cell.pnlByExpiryUsd).map(([expiry, pnl]) => [expiry, roundCents(pnl)]),
      ),
    })),
  };
}

function roundNullable(value: number | null, round: (value: number) => number): number | null {
  return value == null ? null : round(value);
}

function roundRiskWindow(window: ExpiryRiskWindow): ExpiryRiskWindow {
  return {
    ...window,
    lossAtZeroSpotUsd: roundCents(window.lossAtZeroSpotUsd),
    worstLossUsd: roundNullable(window.worstLossUsd, roundCents),
    worstLossSpotUsd: roundNullable(window.worstLossSpotUsd, Math.round),
    bestProfitUsd: roundNullable(window.bestProfitUsd, roundCents),
    bestProfitSpotUsd: roundNullable(window.bestProfitSpotUsd, Math.round),
    breakevenSpotsUsd: window.breakevenSpotsUsd.map(Math.round),
  };
}

function extremumIndex(
  points: PortfolioPnlPoint[],
  pick: (a: number, b: number) => boolean,
): number {
  let found = 0;
  points.forEach((point, index) => {
    const current = points[found];
    if (current != null && pick(point.expiryPnlUsd, current.expiryPnlUsd)) found = index;
  });
  return found;
}

export function trimPayoffFacts(
  curve: PortfolioPnlCurve,
  forwardDays: number,
): PortfolioAssistantPayoffFacts {
  const { points, riskWindows: _riskWindows, ...facts } = curve;
  const keep = new Set<number>();
  for (let index = 0; index < points.length; index += PAYOFF_POINT_STRIDE) keep.add(index);
  if (points.length > 0) {
    keep.add(points.length - 1);
    keep.add(extremumIndex(points, (a, b) => a < b));
    keep.add(extremumIndex(points, (a, b) => a > b));
  }
  for (const breakEven of curve.breakEvenPricesUsd) {
    const above = points.findIndex((point) => point.underlyingPriceUsd >= breakEven);
    if (above === -1) continue;
    keep.add(above);
    if (above > 0) keep.add(above - 1);
  }
  return {
    ...facts,
    currentSpotUsd: curve.currentSpotUsd == null ? null : roundCents(curve.currentSpotUsd),
    breakEvenPricesUsd: curve.breakEvenPricesUsd.map(roundCents),
    maxProfitUsd: curve.maxProfitUsd == null ? null : roundCents(curve.maxProfitUsd),
    maxLossUsd: curve.maxLossUsd == null ? null : roundCents(curve.maxLossUsd),
    points: [...keep]
      .sort((a, b) => a - b)
      .flatMap((index) => points[index] ?? [])
      .map(({ forwardPnlUsd, ...point }) => {
        const rounded = {
          underlyingPriceUsd: roundCents(point.underlyingPriceUsd),
          nowPnlUsd: roundCents(point.nowPnlUsd),
          expiryPnlUsd: roundCents(point.expiryPnlUsd),
        };
        return forwardDays > 0
          ? { ...rounded, forwardPnlUsd: forwardPnlUsd == null ? null : roundCents(forwardPnlUsd) }
          : rounded;
      }),
  };
}

export function buildRiskBudgetFacts(
  payoff: Pick<PortfolioPnlCurve, 'status' | 'riskWindows'>,
  uncoveredShorts: UncoveredShort[] | null,
): PortfolioAssistantRiskBudgetFacts {
  const riskWindows = payoff.riskWindows.map(roundRiskWindow);
  const shorts = (uncoveredShorts ?? []).map((short) => ({
    legId: short.legId,
    expiry: short.expiry,
    strike: short.strike,
    right: short.optionRight,
    size: short.size,
  }));
  const facts = { riskWindows, uncoveredShorts: shorts };
  if (payoff.status !== 'ok' || riskWindows.length === 0) {
    return {
      ...facts,
      worstLossUsd: null,
      unboundedAfter: null,
      note: `Risk windows are unavailable (payoff status ${payoff.status}); worstLossUsd is unknown, not unbounded.`,
    };
  }
  const unbounded = riskWindows.find((window) => window.upsideUnbounded);
  if (unbounded != null) {
    return {
      ...facts,
      worstLossUsd: null,
      unboundedAfter: unbounded.from,
      note: `Loss is unbounded on a rally from ${unbounded.from} because live calls are net short; a total max-loss budget is only reachable after covering or closing uncoveredShorts.`,
    };
  }
  const worst = riskWindows.reduce((low, window) =>
    (window.worstLossUsd ?? 0) < (low.worstLossUsd ?? 0) ? window : low,
  );
  return {
    ...facts,
    worstLossUsd: worst.worstLossUsd,
    unboundedAfter: null,
    note: `worstLossUsd is the lowest entry-relative P&L across expiry windows (negative is a loss), at spot ${worst.worstLossSpotUsd ?? 'n/a'} by ${worst.until}. It is an expiry bound, not intraday margin.`,
  };
}

export function toShockFacts(
  grid: ShockGridCell[][],
  meta: ShockGridMeta,
): PortfolioAssistantShockFacts | null {
  const rows = grid.filter((row) => row.length > 0);
  const firstRow = rows[0];
  if (firstRow == null) return null;
  return {
    rowsAtmShiftVolPts: rows.flatMap((row) => row[0]?.atmShiftVolPts ?? []),
    columnsSkewShiftPerLogK: firstRow.map((cell) => cell.skewShiftPerLogK),
    totalPnlUsd: rows.map((row) => row.map((cell) => roundCents(cell.totalPnlUsd))),
    meta,
  };
}

export function trimShockFacts(facts: PortfolioAssistantShockFacts): PortfolioAssistantShockFacts {
  const keepRow = facts.rowsAtmShiftVolPts.map(
    (value) => Math.abs(value) <= SHOCK_MAX_ATM_SHIFT_VOL_PTS,
  );
  const keepColumn = facts.columnsSkewShiftPerLogK.map(
    (value) => Math.abs(value) <= SHOCK_MAX_SKEW_SHIFT_PER_LOG_K,
  );
  return {
    ...facts,
    rowsAtmShiftVolPts: facts.rowsAtmShiftVolPts.filter((_, index) => keepRow[index]),
    columnsSkewShiftPerLogK: facts.columnsSkewShiftPerLogK.filter((_, index) => keepColumn[index]),
    totalPnlUsd: facts.totalPnlUsd
      .filter((_, index) => keepRow[index])
      .map((row) => row.filter((_, index) => keepColumn[index])),
  };
}

export function compactPortfolioAssistantContext(
  context: PortfolioAssistantContext,
  heldPositions: Array<{ underlying: string; strike: number }>,
): PortfolioAssistantContext {
  return {
    ...context,
    positions: context.positions.slice(0, 50),
    strikeFacts: context.strikeFacts.slice(0, 60),
    breakEvenFacts: context.breakEvenFacts.slice(0, 50),
    strategyFacts: context.strategyFacts.slice(0, 25),
    tradeHistoryFacts:
      context.tradeHistoryFacts == null
        ? null
        : {
            ...context.tradeHistoryFacts,
            trades: context.tradeHistoryFacts.trades.slice(0, COMPACT_TRADE_CONTEXT_LIMIT),
            truncated:
              context.tradeHistoryFacts.truncated ||
              context.tradeHistoryFacts.trades.length > COMPACT_TRADE_CONTEXT_LIMIT,
            totals: summarizeTradeFacts(
              context.tradeHistoryFacts.trades.slice(0, COMPACT_TRADE_CONTEXT_LIMIT),
            ),
          },
    ...(context.historyAuditFacts
      ? {
          historyAuditFacts: {
            ...context.historyAuditFacts,
            includedFillCount: Math.min(
              context.historyAuditFacts.includedFillCount,
              COMPACT_TRADE_CONTEXT_LIMIT,
            ),
          },
        }
      : {}),
    accountEquityFacts:
      context.accountEquityFacts == null
        ? null
        : {
            ...context.accountEquityFacts,
            transactions: context.accountEquityFacts.transactions.slice(
              0,
              COMPACT_ACCOUNT_TRANSACTION_LIMIT,
            ),
            transactionsTruncated:
              context.accountEquityFacts.transactionsTruncated ||
              context.accountEquityFacts.transactions.length > COMPACT_ACCOUNT_TRANSACTION_LIMIT,
          },
    marketFacts: {
      ...context.marketFacts,
      underlyings: context.marketFacts.underlyings.map((facts) => {
        const heldStrikes = new Set(
          heldPositions
            .filter((leg) => leg.underlying === facts.underlying)
            .map((leg) => leg.strike),
        );
        return {
          ...facts,
          heldExpiryChains: facts.heldExpiryChains.map((chain) =>
            narrowChain(chain, COMPACT_CHAIN_STRIKE_BAND, heldStrikes),
          ),
        };
      }),
    },
    horizonScenarios:
      context.horizonScenarios == null
        ? null
        : {
            ...context.horizonScenarios,
            cells: context.horizonScenarios.cells.map((cell) => ({ ...cell, pnlByExpiryUsd: {} })),
          },
    limitations: [...context.limitations, CONTEXT_COMPACTED_LIMITATION],
  };
}

export interface AssemblePortfolioAssistantContextInput {
  positionFocus?: AssistantPositionFocus | undefined;
  policy?: AssistantContextPolicy;
  source: PortfolioSource;
  underlying: string | null;
  forwardDays: number;
  nowMs: number;
  portfolioRef: string;
  computation: Pick<PortfolioMetricsComputation, 'positions' | 'metrics'>;
  legsWithMarks: Array<{ leg: PositionLeg; mark: MarkContext }> | null;
  horizonScenarios: PortfolioHorizonScenarios | null;
  marketFacts: PortfolioAssistantMarketFacts;
  tradeHistoryFacts: PortfolioAssistantTradeHistoryFacts | null;
  historyAuditFacts?: PortfolioAssistantHistoryAudit;
  accountEquityFacts?: PortfolioAssistantAccountEquityFacts | null;
  userMemoryFacts?: PortfolioAssistantUserMemoryFacts | null;
  levelInputs?: PortfolioAssistantLevelInputs | null;
  /** Limitations found while loading inputs, appended after the engine's own. */
  limitations: string[];
  maxContextCharacters: number;
}

function bookVsMarket(
  input: AssemblePortfolioAssistantContextInput,
  positions: Array<{
    underlying: string;
    expiry: string;
    strike: number;
    optionRight: 'call' | 'put';
    size: number;
  }>,
  pnlCurve: Pick<PortfolioPnlCurve, 'underlying' | 'currentSpotUsd' | 'status' | 'riskWindows'>,
): PortfolioAssistantBookVsMarketFacts | null {
  const underlying = pnlCurve.underlying;
  const spotUsd = pnlCurve.currentSpotUsd;
  if (underlying == null || spotUsd == null || pnlCurve.status !== 'ok') return null;
  const market = input.marketFacts.underlyings.find((facts) => facts.underlying === underlying);
  return buildBookVsMarketFacts({
    underlying,
    spotUsd,
    nowMs: input.nowMs,
    riskWindows: pnlCurve.riskWindows,
    termStructure: market?.termStructure?.rows ?? [],
    heldExpiryChains: market?.heldExpiryChains ?? [],
    heldLegs: positions.filter((leg) => leg.underlying === underlying && leg.size !== 0),
    levels: input.levelInputs?.underlying === underlying ? input.levelInputs : null,
  });
}

export function assemblePortfolioAssistantContext(
  input: AssemblePortfolioAssistantContextInput,
): PortfolioAssistantContext {
  const { positions, metrics } = input.computation;
  const riskFacts = buildPortfolioAssistantRiskFacts(positions, metrics);
  const focus = input.positionFocus;
  if (
    focus &&
    !riskFacts.positions.some(
      (leg) =>
        leg.legId === focus.legId &&
        leg.underlying === focus.underlying &&
        leg.expiry === focus.expiry &&
        leg.strike === focus.strike &&
        leg.optionRight === focus.optionRight,
    )
  ) {
    throw new PortfolioAssistantServiceError(
      'portfolio_stale',
      'Selected position changed. Refresh your portfolio.',
      409,
      true,
    );
  }
  const ageMs = Math.max(0, input.nowMs - metrics.generatedAt);
  const partial = riskFacts.limitations.length > 0;
  const limitations = [...riskFacts.limitations];
  if (riskFacts.mixedUnderlyings)
    limitations.push(
      'The portfolio contains mixed underlyings; one spot shock does not apply uniformly.',
    );
  if (positions.length > 100)
    limitations.push(
      `${positions.length - 100} position(s) were omitted after deterministic leg ID sorting.`,
    );
  if (metrics.byStrike.length > 120)
    limitations.push(
      `${metrics.byStrike.length - 120} strike row(s) were omitted after expiry/strike sorting.`,
    );
  if (metrics.byExpiry.length > 40)
    limitations.push(
      `${metrics.byExpiry.length - 40} expiry row(s) were omitted after expiry sorting.`,
    );
  const horizonScenarios = compactHorizonScenarios(input.horizonScenarios);
  if (horizonScenarios == null && input.policy?.scenarios !== false) {
    limitations.push('Multi-horizon scenarios could not be computed.');
  } else if (horizonScenarios != null && horizonScenarios.status !== 'ok') {
    limitations.push(`Multi-horizon scenario status is ${horizonScenarios.status}.`);
  }
  limitations.push(...input.limitations);

  const { totals, pnlCurve } = metrics;
  const expiries = [...new Set(positions.map((leg) => leg.expiry))].sort();
  const uncoveredShorts =
    input.legsWithMarks == null
      ? null
      : findUncoveredShorts(input.legsWithMarks, metrics.generatedAt);

  const context: PortfolioAssistantContext = {
    ...(input.policy
      ? {
          contextSelection: {
            intent: input.policy.intent,
            omittedSections: [
              ...(!input.policy.market ? ['marketFacts', 'bookVsMarketFacts'] : []),
              ...(!input.policy.history ? ['tradeHistoryFacts', 'accountEquityFacts'] : []),
              ...(!input.policy.scenarios
                ? ['horizonScenarios', 'shockFacts', 'payoffFacts.points']
                : []),
            ],
          },
        }
      : {}),
    markTimestamps: Object.fromEntries(
      positions.flatMap((leg) => {
        const mark = riskFacts.positions.find((fact) => fact.legId === leg.legId)?.currentMarkUsd;
        return leg.venueMarkTs != null && leg.venueMarkPriceUsd === mark
          ? [[leg.legId, leg.venueMarkTs]]
          : [];
      }),
    ),
    headline: {
      asOf: new Date(metrics.generatedAt).toISOString(),
      underlying: pnlCurve.underlying ?? input.underlying,
      spotUsd: pnlCurve.currentSpotUsd,
      unrealizedPnlUsd: riskFacts.missingMarkLegIds.length > 0 ? null : totals.unrealizedPnlUsd,
      netDeltaCoin: totals.netDeltaCoin,
      netThetaUsd: totals.netThetaUsd,
      netVegaUsd: totals.netVegaUsd,
      openLegCount: positions.length,
      nearestExpiry: expiries[0] ?? null,
    },
    schemaVersion: 1,
    source: input.source,
    underlying: input.underlying,
    portfolioRef: input.portfolioRef,
    toolHints: [...PORTFOLIO_ASSISTANT_TOOL_HINTS],
    riskBudgetFacts: buildRiskBudgetFacts(pnlCurve, uncoveredShorts),
    forwardDays: input.forwardDays,
    generatedAt: metrics.generatedAt,
    dataFreshness: {
      state: ageMs > STALE_AFTER_MS ? 'stale' : partial ? 'partial' : 'fresh',
      staleAfterMs: STALE_AFTER_MS,
      explanation:
        ageMs > STALE_AFTER_MS
          ? `Snapshot is ${ageMs} ms old.`
          : partial
            ? 'Some calculations have explicit exclusions or unavailable inputs.'
            : null,
    },
    ...(focus ? { focusedLegId: focus.legId } : {}),
    positions: [...riskFacts.positions]
      .sort(
        (a, b) =>
          Number(b.legId === focus?.legId) - Number(a.legId === focus?.legId) ||
          a.legId.localeCompare(b.legId),
      )
      .slice(0, 100),
    totals,
    expiryFacts: metrics.byExpiry.slice(0, 40),
    strikeFacts: metrics.byStrike.slice(0, 120),
    strategyFacts: metrics.strategies.slice(0, 50),
    breakEvenFacts: metrics.breakEven.slice(0, 100),
    payoffFacts:
      input.policy?.scenarios === false
        ? { ...trimPayoffFacts(pnlCurve, input.forwardDays), points: [] }
        : trimPayoffFacts(pnlCurve, input.forwardDays),
    horizonScenarios,
    marketFacts: input.marketFacts,
    shockFacts:
      input.policy?.scenarios === false
        ? null
        : toShockFacts(metrics.shockGrid, metrics.shockGridMeta),
    accountingFacts: metrics.accounting,
    tradeHistoryFacts: input.tradeHistoryFacts,
    ...(input.historyAuditFacts ? { historyAuditFacts: input.historyAuditFacts } : {}),
    accountEquityFacts: input.accountEquityFacts ?? null,
    userMemoryFacts: input.userMemoryFacts ?? null,
    bookVsMarketFacts:
      input.policy?.market === false ? null : bookVsMarket(input, positions, pnlCurve),
    topContributors: {
      delta: rankPortfolioRiskContributors(riskFacts, 'delta').slice(0, 10),
      gamma: rankPortfolioRiskContributors(riskFacts, 'gamma').slice(0, 10),
      vega: rankPortfolioRiskContributors(riskFacts, 'vega').slice(0, 10),
      theta: rankPortfolioRiskContributors(riskFacts, 'theta').slice(0, 10),
      vanna: rankPortfolioRiskContributors(riskFacts, 'vanna').slice(0, 10),
      volga: rankPortfolioRiskContributors(riskFacts, 'volga').slice(0, 10),
    },
    limitations,
  };

  let shaped = context;
  if (
    context.shockFacts != null &&
    JSON.stringify(context).length >= input.maxContextCharacters * SHOCK_TRIM_BUDGET_SHARE
  ) {
    shaped = {
      ...context,
      shockFacts: trimShockFacts(context.shockFacts),
      limitations: [
        ...context.limitations,
        `shockFacts keeps ATM shifts within ±${SHOCK_MAX_ATM_SHIFT_VOL_PTS} vol points and skew tilts within ±${SHOCK_MAX_SKEW_SHIFT_PER_LOG_K} per log-strike to save context.`,
      ],
    };
  }
  return JSON.stringify(shaped).length > input.maxContextCharacters
    ? compactPortfolioAssistantContext(shaped, positions)
    : shaped;
}

export class PortfolioAssistantContextBuilder {
  constructor(
    private readonly configuration: PortfolioAssistantConfiguration,
    private readonly marketData: AssistantMarketDataReader | null = null,
    private readonly tradeLedger: ExchangePortfolioLedgerStore | null = null,
    private readonly now: () => number = Date.now,
    private readonly portfolioRefs: PortfolioRefStore = new PortfolioRefStore(),
    private readonly ledgerMatchesSession: (accountId: string, venue: string) => boolean = () =>
      true,
    private readonly accountLedger: PortfolioAssistantAccountLedgerReader | null = null,
    private readonly sessionNetwork: (
      accountId: string,
      source: PortfolioSource,
    ) => 'mainnet' | 'testnet' | null = () => null,
    private readonly ledgerAccountId: (accountId: string, source: PortfolioSource) => string = (
      accountId,
    ) => accountId,
    private readonly paradexAccount:
      | ((accountId: string) => Promise<ParadexAccountSummary | null>)
      | null = null,
    private readonly historyCheckedAt: (
      accountId: string,
      source: PortfolioSource,
    ) => number | null = () => null,
  ) {}

  private async buildAccountEquity(
    input: BuildPortfolioAssistantContextInput,
    limitations: string[],
  ): Promise<PortfolioAssistantAccountEquityFacts | null> {
    if (input.source === 'paradex' && this.paradexAccount != null) {
      try {
        const account = await this.paradexAccount(input.accountId);
        if (account == null) return null;
        limitations.push(
          'Paradex account facts cover all assets. Cash movements, funding history and hypothetical-order margin are not included in this account snapshot.',
        );
        return {
          venue: 'paradex',
          venueAccount: account.venueAccount,
          network: account.environment === 'test' ? 'testnet' : 'mainnet',
          asOf: new Date(account.fetchedAt).toISOString(),
          basis:
            'Venue-reported account_value includes unrealized P&L. Total collateral is separate from the cash ledger; no P&L decomposition is inferred. Settlement asset is displayed at 1:1 USD.',
          equityUsd: account.equityUsd,
          totalCollateralUsd: account.totalCollateralUsd ?? null,
          cashUsd: null,
          unrealisedPnlUsd: null,
          sessionRealisedPnlUsd: null,
          marginUsd: account.equityUsd,
          requiredMarginUsd: account.initialMarginUsd,
          remainingMarginUsd: account.freeCollateralUsd,
          maintenanceMarginUsd: account.maintenanceMarginUsd,
          cash: [],
          dailyEquity: [],
          transactions: [],
          transactionsTruncated: false,
          windowDays: 0,
        };
      } catch {
        limitations.push('Paradex account equity and margin could not be read.');
        return null;
      }
    }
    if (input.source !== 'thalex' || this.accountLedger == null) return null;
    try {
      const result = await this.accountLedger.fetchAccountLedger(
        input.accountId,
        this.now() - ACCOUNT_LEDGER_WINDOW_DAYS * DAY_MS,
      );
      if (result == null) {
        limitations.push(
          'Thalex account equity is unavailable because no Thalex session is connected.',
        );
        return null;
      }
      const facts = buildAccountEquityFacts(result.ledger, result.network);
      if (facts.transactionsTruncated) {
        limitations.push(
          `accountEquityFacts lists the ${ACCOUNT_TRANSACTION_LIMIT} most recent cash transactions of the last ${ACCOUNT_LEDGER_WINDOW_DAYS} days.`,
        );
      }
      return facts;
    } catch {
      limitations.push('Thalex account equity and cash transactions could not be loaded.');
      return null;
    }
  }

  private async buildMarketFacts(
    positions: Array<{ underlying: string; expiry: string; strike: number }>,
    fallbackUnderlying: string | null,
    spotUsd: number | null,
  ): Promise<PortfolioAssistantMarketFacts> {
    const reader = this.marketData;
    if (!reader) return { underlyings: [], unavailable: ['Market data reader is not configured.'] };
    const underlyings = [...new Set(positions.map((leg) => leg.underlying))];
    if (underlyings.length === 0 && fallbackUnderlying) underlyings.push(fallbackUnderlying);
    const unavailable: string[] = [];
    if (underlyings.length > MARKET_UNDERLYING_LIMIT) {
      unavailable.push(
        `Market facts cover ${MARKET_UNDERLYING_LIMIT} of ${underlyings.length} underlyings; use tools for the rest.`,
      );
    }
    const facts = await Promise.all(
      underlyings.slice(0, MARKET_UNDERLYING_LIMIT).map(async (underlying) => {
        const legs = positions.filter((leg) => leg.underlying === underlying);
        const expiries = [...new Set(legs.map((leg) => leg.expiry))].sort();
        if (expiries.length > MARKET_EXPIRY_LIMIT) {
          unavailable.push(
            `${underlying}: chains included for the ${MARKET_EXPIRY_LIMIT} nearest of ${expiries.length} held expiries.`,
          );
        }
        const reference = underlyings.length === 1 ? spotUsd : null;
        const [overview, surface, ...chains] = await Promise.all([
          reader.marketOverview(underlying),
          reader.volSurface(underlying, {
            includeVenueAtm: false,
            maxExpiries: TERM_STRUCTURE_EXPIRY_LIMIT,
          }),
          ...expiries.slice(0, MARKET_EXPIRY_LIMIT).map((expiry) =>
            reader.optionChain(underlying, expiry, {
              minStrike: reference == null ? undefined : reference * (1 - CHAIN_STRIKE_BAND),
              maxStrike: reference == null ? undefined : reference * (1 + CHAIN_STRIKE_BAND),
              includeStrikes: legs.filter((leg) => leg.expiry === expiry).map((leg) => leg.strike),
            }),
          ),
        ]);
        if (chains.some((chain) => chain.ok)) {
          unavailable.push(
            `${underlying} heldExpiryChains omit in-the-money sides beyond ±${CHAIN_BOTH_SIDES_BAND * 100}% of each forward, except held strikes; use oggregator_option_chain for those quotes.`,
          );
        }
        if (!overview.ok) unavailable.push(`${underlying} overview: ${overview.error}`);
        if (!surface.ok) unavailable.push(`${underlying} term structure: ${surface.error}`);
        const heldStrikes = new Set(legs.map((leg) => leg.strike));
        const heldExpiryChains: Array<CompactChain & { units: string }> = [];
        chains.forEach((chain, index) => {
          if (chain.ok) {
            heldExpiryChains.push(
              outOfTheMoneyChain(
                reference == null
                  ? narrowChain(chain.data, CHAIN_STRIKE_BAND, heldStrikes)
                  : chain.data,
                heldStrikes,
              ),
            );
          } else {
            unavailable.push(`${underlying} ${expiries[index]} chain: ${chain.error}`);
          }
        });
        return {
          underlying,
          overview: overview.ok ? overview.data : null,
          termStructure: surface.ok ? surface.data : null,
          heldExpiryChains,
        };
      }),
    );
    return { underlyings: facts, unavailable };
  }

  private async buildLevelInputs(
    underlying: string | null,
    positions: Array<{ underlying: string; expiry: string }>,
  ): Promise<PortfolioAssistantLevelInputs | null> {
    const reader = this.marketData;
    if (!reader || underlying == null) return null;
    const expiries = [
      ...new Set(positions.filter((leg) => leg.underlying === underlying).map((leg) => leg.expiry)),
    ]
      .sort()
      .slice(0, MARKET_EXPIRY_LIMIT);
    const [gamma, timeAtPrice, breakEvens] = await Promise.all([
      reader.gammaExposure(underlying),
      reader.timeAtPrice(underlying, PRICE_LEVEL_LOOKBACK_DAYS),
      Promise.all(expiries.map((expiry) => reader.breakEven(underlying, expiry))),
    ]);
    return compactLevelInputs(underlying, gamma, timeAtPrice, breakEvens, expiries);
  }

  private async buildTradeHistory(
    input: BuildPortfolioAssistantContextInput,
    limitations: string[],
  ): Promise<{
    facts: PortfolioAssistantTradeHistoryFacts | null;
    audit: PortfolioAssistantHistoryAudit;
  }> {
    const iso = (value: number | null) => (value == null ? null : new Date(value).toISOString());
    const audit: PortfolioAssistantHistoryAudit = {
      status: 'unsupported',
      recordedFillCount: null,
      includedFillCount: 0,
      firstFillAt: null,
      lastFillAt: null,
      lastSyncedAt: null,
      lastCheckedAt: iso(this.historyCheckedAt(input.accountId, input.source)),
      premiumBoughtUsd: null,
      premiumSoldUsd: null,
      feesUsd: null,
      realizedPnlUsd: null,
      fillsWithoutFee: null,
      fillsWithoutRealizedPnl: null,
    };
    if (!isLedgerVenue(input.source)) return { facts: null, audit };
    if (!this.tradeLedger?.enabled) {
      audit.status = 'disabled';
      limitations.push(
        'Venue trade history is unavailable because the trade ledger is not configured.',
      );
      return { facts: null, audit };
    }
    if (!this.ledgerMatchesSession(input.accountId, input.source)) {
      audit.status = 'testnet';
      limitations.push(
        'Venue trade history is not shown for a testnet session; the ledger holds mainnet fills only.',
      );
      return { facts: null, audit };
    }
    try {
      const identity = this.ledgerAccountId(input.accountId, input.source);
      const [trades, summary] = await Promise.all([
        this.tradeLedger.loadTrades(
          identity,
          input.source,
          TRADE_CONTEXT_LIMIT + 1,
          input.underlying ?? undefined,
        ),
        this.tradeLedger.loadTradeSummary(identity, input.source, input.underlying ?? undefined),
      ]);
      if (input.source === 'paradex') {
        limitations.push(
          'Paradex option fills are initially imported from the last 90 days and updated incrementally. Recorded history may not cover account inception; perpetual fills and funding are excluded from option accounting.',
        );
      }
      const facts = buildTradeHistoryFacts(
        input.source,
        trades,
        input.underlying,
        TRADE_CONTEXT_LIMIT,
      );
      facts.truncated = facts.truncated || summary.tradeCount > facts.trades.length;
      if (facts.truncated) {
        limitations.push(
          `tradeHistoryFacts lists the ${TRADE_CONTEXT_LIMIT} most recent trades; accountingFacts totals cover recorded history, not guaranteed lifetime coverage.`,
        );
      }
      return {
        facts,
        audit: {
          ...audit,
          status:
            summary.lastSyncedAtMs == null
              ? 'not_synced'
              : summary.tradeCount > 0
                ? 'available'
                : 'empty',
          recordedFillCount: summary.lastSyncedAtMs == null ? null : summary.tradeCount,
          includedFillCount: facts.trades.length,
          firstFillAt: iso(summary.historyFromMs),
          lastFillAt: iso(summary.lastTradeAtMs),
          lastSyncedAt: iso(summary.lastSyncedAtMs),
          premiumBoughtUsd: summary.lastSyncedAtMs == null ? null : summary.grossBuyPremiumUsd,
          premiumSoldUsd: summary.lastSyncedAtMs == null ? null : summary.grossSellPremiumUsd,
          feesUsd: summary.knownFeesUsd == null ? null : roundCents(summary.knownFeesUsd),
          realizedPnlUsd:
            summary.realizedPnlUsd == null ? null : roundCents(summary.realizedPnlUsd),
          fillsWithoutFee: summary.lastSyncedAtMs == null ? null : summary.fillsWithoutFee,
          fillsWithoutRealizedPnl:
            summary.lastSyncedAtMs == null ? null : summary.fillsWithoutRealizedPnl,
        },
      };
    } catch {
      audit.status = 'failed';
      limitations.push('Venue trade history could not be loaded.');
      return { facts: null, audit };
    }
  }

  async buildPortfolioAssistantContext(
    input: BuildPortfolioAssistantContextInput,
  ): Promise<PortfolioAssistantContext> {
    const policy = selectAssistantContextPolicy(input.question, input.previousIntent);
    input.onProgress?.('loading_portfolio');
    const underlying = input.underlying ?? undefined;
    await bootstrapPortfolioForAccount(input.accountId, input.source, underlying);
    const runtime = getOrCreatePortfolioRuntime(input.accountId, input.source, underlying);
    const snapshot = runtime.computeMetricsAt(input.forwardDays);
    if (snapshot.error != null) {
      throw new PortfolioAssistantServiceError(
        'portfolio_unavailable',
        'Portfolio analytics are not available right now.',
        503,
        true,
      );
    }
    const horizonScenarios = policy.scenarios
      ? runtime.computeHorizonScenarios(
          [...SCENARIO_HORIZONS_DAYS, input.forwardDays],
          SCENARIO_SPOT_MOVES_PCT,
        )
      : null;
    const limitations: string[] = [];
    if (policy.history) input.onProgress?.('loading_history');
    if (policy.market) input.onProgress?.('checking_quotes');
    const [history, levelInputs, accountEquityFacts, marketFacts] = await Promise.all([
      policy.history ? this.buildTradeHistory(input, limitations) : null,
      policy.market
        ? this.buildLevelInputs(snapshot.metrics.pnlCurve.underlying, snapshot.positions)
        : null,
      policy.history ? this.buildAccountEquity(input, limitations) : null,
      policy.market
        ? this.buildMarketFacts(
            snapshot.positions,
            input.underlying,
            snapshot.metrics.pnlCurve.currentSpotUsd,
          )
        : { underlyings: [], unavailable: [] },
    ]);
    const context = assemblePortfolioAssistantContext({
      positionFocus: input.positionFocus,
      policy,
      source: input.source,
      underlying: input.underlying,
      forwardDays: input.forwardDays,
      nowMs: this.now(),
      portfolioRef: this.portfolioRefs.mint({
        accountId: input.accountId,
        source: input.source,
        underlying: input.underlying,
        generatedAt: snapshot.metrics.generatedAt,
        network: accountEquityFacts?.network ?? this.sessionNetwork(input.accountId, input.source),
      }),
      computation: snapshot,
      legsWithMarks: runtime.legsWithMarks(),
      horizonScenarios,
      marketFacts,
      tradeHistoryFacts: history?.facts ?? null,
      ...(history ? { historyAuditFacts: history.audit } : {}),
      accountEquityFacts,
      userMemoryFacts: input.userMemoryFacts ?? null,
      levelInputs,
      limitations,
      maxContextCharacters: this.configuration.maxContextCharacters,
    });
    context.network =
      accountEquityFacts?.network ?? this.sessionNetwork(input.accountId, input.source);
    return context;
  }
}
