import { z } from 'zod';

import { VenueIdSchema } from './ws.js';

export const PositionSourceSchema = z.enum([
  'manual',
  'paper',
  'deribit',
  'okx',
  'binance',
  'bybit',
  'derive',
  'coincall',
  'thalex',
  'gateio',
  'paradex',
]);
export type PositionSource = z.infer<typeof PositionSourceSchema>;

export const PortfolioSourceSchema = z.enum([
  'manual',
  'paper',
  'deribit',
  'okx',
  'binance',
  'bybit',
  'derive',
  'coincall',
  'thalex',
  'gateio',
  'paradex',
]);
export type PortfolioSource = z.infer<typeof PortfolioSourceSchema>;

export const PositionLegSchema = z.object({
  legId: z.string().min(1),
  underlying: z.string().min(1),
  expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  strike: z.number().positive(),
  optionRight: z.enum(['call', 'put']),
  size: z.number().refine((v) => v !== 0, 'size must be non-zero'),
  entryPriceUsd: z.number().positive(),
  entryIv: z.number().nonnegative().nullable(),
  // True when entryIv was back-solved from price+forward+T (not user/venue
  // supplied) so the UI can mark it as model-derived.
  entryIvIsModel: z.boolean().optional(),
  // How a venue leg's entryIv was obtained: back-solved from its opening fills, or
  // the first live IV the server saw. Absent for manual/paper legs.
  entryIvSource: z.enum(['fill', 'first_seen']).optional(),
  // Underlying price at entryTs, the spot anchor for P&L attribution. Fill-anchored
  // legs set entryTs to the amount-weighted time of the same opening fills.
  entryUnderlyingUsd: z.number().positive().nullable().optional(),
  // Realized PnL accumulated by prior partial closes on this leg. Manual
  // upserts that reduce or flip size fold the closed slice into this field
  // instead of dropping it.
  realizedPnlUsd: z.number().default(0),
  entryTs: z.number().int().nonnegative(),
  venueHint: VenueIdSchema.nullable(),
  source: PositionSourceSchema,
  // Mark the holding venue reports for this position. Open P&L uses it over the
  // cross-venue mid so the total matches the venue's own unrealized P&L.
  venueMarkPriceUsd: z.number().nonnegative().nullable().optional(),
  venueMarkTs: z.number().int().nonnegative().nullable().optional(),
  venueDelta: z.number().min(-1.05).max(1.05).nullable().optional(),
});
export type PositionLeg = z.infer<typeof PositionLegSchema>;

// Perpetuals and dated futures held next to the options. They carry delta 1 per coin and
// no other greeks, so they are kept out of PositionLeg, whose consumers all assume an option.
export const LinearPositionSchema = z.object({
  instrumentName: z.string().min(1),
  underlying: z.string().min(1),
  kind: z.enum(['perpetual', 'future']),
  expiry: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  sizeCoin: z.number().refine((v) => v !== 0, 'size must be non-zero'),
  entryPriceUsd: z.number().positive(),
  markPriceUsd: z.number().nonnegative().nullable(),
  source: PositionSourceSchema,
});
export type LinearPosition = z.infer<typeof LinearPositionSchema>;

// At three decimal places, values below this threshold display as 0.000 coin.
export const DELTA_HEDGE_TOLERANCE_COIN = 0.0005;

export const DeltaHedgeStateSchema = z.enum(['neutral', 'offsetting', 'long', 'short', 'unknown']);
export type DeltaHedgeState = z.infer<typeof DeltaHedgeStateSchema>;

export const DeltaExposureSchema = z.object({
  underlying: z.string().min(1),
  optionsDeltaCoin: z.number().nullable(),
  linearDeltaCoin: z.number(),
  netDeltaCoin: z.number().nullable(),
  hedgeState: DeltaHedgeStateSchema,
});
export type DeltaExposure = z.infer<typeof DeltaExposureSchema>;

export const ExchangePortfolioVenueSchema = z.enum(['derive', 'thalex', 'paradex']);
export type ExchangePortfolioVenue = z.infer<typeof ExchangePortfolioVenueSchema>;

export const ExchangePortfolioTradeSchema = z.object({
  venue: ExchangePortfolioVenueSchema,
  tradeId: z.string().min(1),
  orderId: z.string().nullable(),
  groupId: z.string().nullable(),
  instrumentName: z.string().min(1),
  underlying: z.string().min(1),
  expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  strike: z.number().positive(),
  optionRight: z.enum(['call', 'put']),
  direction: z.enum(['buy', 'sell']),
  amount: z.number().positive(),
  priceUsd: z.number().nonnegative(),
  feeUsd: z.number().nullable(),
  realizedPnlUsd: z.number().nullable(),
  liquidityRole: z.enum(['maker', 'taker']).nullable(),
  timestampMs: z.number().int().nonnegative(),
  underlyingPriceUsd: z.number().finite().positive().nullable().optional(),
});
export type ExchangePortfolioTrade = z.infer<typeof ExchangePortfolioTradeSchema>;

export const ExchangeTradesResponseSchema = z.object({
  accountId: z.string(),
  venue: ExchangePortfolioVenueSchema,
  // False when DATABASE_URL is unset: venue fills are never persisted, so an
  // empty list means "no history", not "no trades".
  ledgerEnabled: z.boolean(),
  trades: z.array(ExchangePortfolioTradeSchema),
});
export type ExchangeTradesResponse = z.infer<typeof ExchangeTradesResponseSchema>;

export const EquityHistoryVenueSchema = z.enum(['derive', 'thalex', 'paradex']);
export type EquityHistoryVenue = z.infer<typeof EquityHistoryVenueSchema>;

export const EquityHistoryRangeSchema = z.enum(['1M', '3M']);
export type EquityHistoryRange = z.infer<typeof EquityHistoryRangeSchema>;

export const EquityHistoryPointSchema = z.object({
  ts: z.number().int().nonnegative(),
  equityUsd: z.number(),
});
export type EquityHistoryPoint = z.infer<typeof EquityHistoryPointSchema>;

// venue_value: the venue's own mark-to-market account value series.
// cash_replay: daily cash balances rebuilt from the venue's transaction log; only exact
// where every product is futures-style settled daily (Thalex).
export const EquityHistoryBasisSchema = z.enum(['venue_value', 'cash_replay']);
export type EquityHistoryBasis = z.infer<typeof EquityHistoryBasisSchema>;

export const EquityHistoryResponseSchema = z.object({
  accountId: z.string(),
  venue: EquityHistoryVenueSchema,
  range: EquityHistoryRangeSchema,
  basis: EquityHistoryBasisSchema,
  fetchedAt: z.number().int().nonnegative(),
  points: z.array(EquityHistoryPointSchema),
});
export type EquityHistoryResponse = z.infer<typeof EquityHistoryResponseSchema>;

// Thalex `required_margin` is the initial margin; the API does not publish maintenance margin.
export const VenueMarginResponseSchema = z.object({
  accountId: z.string(),
  venue: z.enum(['thalex', 'paradex']),
  initialMarginUsd: z.number(),
  marginUsd: z.number(),
  remainingMarginUsd: z.number(),
  maintenanceMarginUsd: z.number().finite().nonnegative().nullable().optional(),
  updatedAt: z.number(),
});
export type VenueMarginResponse = z.infer<typeof VenueMarginResponseSchema>;

export const PortfolioAccountingSchema = z.object({
  openGrossDebitUsd: z.number().nonnegative(),
  openGrossCreditUsd: z.number().nonnegative(),
  openNetPremiumUsd: z.number(),
  // Gross premium across every persisted fill, closed legs included. Null when
  // the source has no fill history (manual, paper, ledger disabled).
  lifetimeGrossDebitUsd: z.number().nonnegative().nullable(),
  lifetimeGrossCreditUsd: z.number().nonnegative().nullable(),
  knownFeesUsd: z.number().nullable(),
  realizedPnlUsd: z.number().nullable(),
  persistedTradeCount: z.number().int().nonnegative().nullable(),
  historyFromMs: z.number().int().nonnegative().nullable(),
  lastSyncedAtMs: z.number().int().nonnegative().nullable(),
  persistence: z.enum(['venue_history', 'position_snapshot', 'unavailable']),
});
export type PortfolioAccounting = z.infer<typeof PortfolioAccountingSchema>;

export const PositionLegInputSchema = PositionLegSchema.omit({
  legId: true,
  entryTs: true,
  realizedPnlUsd: true,
  entryIvIsModel: true,
}).extend({
  legId: z.string().min(1).optional(),
  entryTs: z.number().int().nonnegative().optional(),
});
export type PositionLegInput = z.infer<typeof PositionLegInputSchema>;

export const VegaByStrikeRowSchema = z.object({
  strike: z.number(),
  expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  optionRight: z.enum(['call', 'put']),
  delta: z.number(),
  vega: z.number(),
  gamma: z.number(),
  theta: z.number(),
  vanna: z.number(),
  volga: z.number(),
  contracts: z.number(),
});
export type VegaByStrikeRow = z.infer<typeof VegaByStrikeRowSchema>;

export const ExpiryBucketRowSchema = z.object({
  expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dte: z.number(),
  vega: z.number(),
  gamma: z.number(),
  theta: z.number(),
  contracts: z.number(),
});
export type ExpiryBucketRow = z.infer<typeof ExpiryBucketRowSchema>;

export const BreakEvenIvRowSchema = z.object({
  legId: z.string(),
  strike: z.number(),
  expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  optionRight: z.enum(['call', 'put']),
  entryIv: z.number().nullable(),
  currentMarkUsd: z.number().nullable(),
  currentIv: z.number().nonnegative().nullable(),
  breakEvenIv: z.number().nonnegative().nullable(),
  ivCushionPct: z.number().nullable(),
  currentIvIsModel: z.boolean().optional(),
  beNote: z.enum(['capped', 'below_intrinsic', 'above_upper']).optional(),
});
export type BreakEvenIvRow = z.infer<typeof BreakEvenIvRowSchema>;

export const VolShockScenarioSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('parallel'),
    bumpVolPts: z.number(),
  }),
  z.object({
    kind: z.literal('skew_tilt'),
    atmStrike: z.number().positive(),
    slopePerLogK: z.number(),
  }),
  z.object({
    kind: z.literal('term_twist'),
    pivotDays: z.number().nonnegative(),
    slopePerYear: z.number(),
  }),
  z.object({
    kind: z.literal('atm_bump'),
    atmStrike: z.number().positive(),
    widthPct: z.number().positive(),
    bumpVolPts: z.number(),
  }),
]);
export type VolShockScenario = z.infer<typeof VolShockScenarioSchema>;

export const VolShockLegResultSchema = z.object({
  legId: z.string(),
  pnlUsd: z.number(),
  bumpedIv: z.number(),
  bumpedMarkUsd: z.number(),
});
export type VolShockLegResult = z.infer<typeof VolShockLegResultSchema>;

export const VolShockResultSchema = z.object({
  scenario: VolShockScenarioSchema,
  totalPnlUsd: z.number(),
  byLeg: z.array(VolShockLegResultSchema),
});
export type VolShockResult = z.infer<typeof VolShockResultSchema>;

// netDeltaCoin is options plus linear positions; the book is delta hedged when it is zero.
export const PortfolioTotalsSchema = z.object({
  netDeltaCoin: z.number(),
  optionsDeltaCoin: z.number().default(0),
  linearDeltaCoin: z.number().default(0),
  netGammaUsd: z.number(),
  netVegaUsd: z.number(),
  netThetaUsd: z.number(),
  netVannaUsd: z.number(),
  netVolgaUsd: z.number(),
  unrealizedPnlUsd: z.number(),
});
export type PortfolioTotals = z.infer<typeof PortfolioTotalsSchema>;

export const ShockGridCellSchema = z.object({
  atmShiftVolPts: z.number(),
  skewShiftPerLogK: z.number(),
  totalPnlUsd: z.number(),
});
export type ShockGridCell = z.infer<typeof ShockGridCellSchema>;

export const ShockGridMetaSchema = z.object({
  totalLegs: z.number().int().nonnegative(),
  pricedLegs: z.number().int().nonnegative(),
  excludedLegIds: z.array(z.string()),
  anchor: z.literal('per_leg_forward'),
});
export type ShockGridMeta = z.infer<typeof ShockGridMetaSchema>;

// Live IV move since each leg's entry IV, fitted as one ATM shift plus one skew tilt
// across legs (vega-weighted, against ln(K/F)). Venue legs have no trade-time IV, so
// their entry IV is the first live IV the server saw: basis 'first_seen'.
// Open P&L since entry, split by full Black-76 revaluation in a fixed order: spot moves
// (delta + gamma), then time (theta), then IV (vega + skew). `otherUsd` is the gap
// between venue marks/fills and the model; legs without an entry anchor are
// `unattributedUsd`. All five parts sum to `openPnlUsd`.
export const PnlAttributionSchema = z.object({
  openPnlUsd: z.number(),
  spotUsd: z.number(),
  timeUsd: z.number(),
  volUsd: z.number(),
  otherUsd: z.number(),
  unattributedUsd: z.number(),
  attributedLegs: z.number().int().nonnegative(),
  totalLegs: z.number().int().nonnegative(),
});
export type PnlAttribution = z.infer<typeof PnlAttributionSchema>;

export const EntryVolDriftSchema = z.object({
  atmShiftVolPts: z.number(),
  skewShiftPerLogK: z.number(),
  volPnlUsd: z.number(),
  anchoredLegs: z.number().int().nonnegative(),
  basis: z.enum(['entry', 'first_seen', 'mixed']),
});
export type EntryVolDrift = z.infer<typeof EntryVolDriftSchema>;

export const PortfolioPnlCurveStatusSchema = z.enum([
  'ok',
  'empty',
  'mixed_underlyings',
  'missing_marks',
]);
export type PortfolioPnlCurveStatus = z.infer<typeof PortfolioPnlCurveStatusSchema>;

export const PortfolioPnlPointSchema = z.object({
  underlyingPriceUsd: z.number().positive(),
  nowPnlUsd: z.number(),
  forwardPnlUsd: z.number().nullable(),
  expiryPnlUsd: z.number(),
});
export type PortfolioPnlPoint = z.infer<typeof PortfolioPnlPointSchema>;

export const ExpiryBasisSchema = z.enum(['common_expiry', 'mixed_expiry']);
export type ExpiryBasis = z.infer<typeof ExpiryBasisSchema>;

// One window per distinct future expiry, ending at that expiry. PnL is relative
// to entry and evaluated at `until`: legs expiring then or earlier settle at
// intrinsic on one spot path, later legs reprice with Black-76 at current IV.
// `upsideUnbounded` is set when the calls alive during the window are net short,
// because spot can keep rising after any earlier settlement, and stays set for
// every later window because that uncapped settlement is part of their P&L.
// `bestProfitUsd` is null by the mirror rule (live calls net long). Spots of the
// worst loss and best profit are the lowest grid spot reaching them.
// The payoff fields default for payloads from servers that predate them.
export const ExpiryRiskWindowSchema = z.object({
  from: z.string(),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  liveLegIds: z.array(z.string()),
  netCallSize: z.number(),
  upsideUnbounded: z.boolean(),
  lossAtZeroSpotUsd: z.number(),
  worstLossUsd: z.number().nullable(),
  worstLossSpotUsd: z.number().nonnegative().nullable(),
  bestProfitUsd: z.number().nullable().default(null),
  bestProfitSpotUsd: z.number().nonnegative().nullable().default(null),
  breakevenSpotsUsd: z.array(z.number().nonnegative()).default([]),
});
export type ExpiryRiskWindow = z.infer<typeof ExpiryRiskWindowSchema>;

export const PortfolioPnlCurveSchema = z.object({
  status: PortfolioPnlCurveStatusSchema,
  underlying: z.string().nullable(),
  currentSpotUsd: z.number().positive().nullable(),
  breakEvenPricesUsd: z.array(z.number().positive()),
  maxProfitUsd: z.number().nullable(),
  maxLossUsd: z.number().nullable(),
  upsideBounded: z.boolean(),
  downsideBounded: z.boolean(),
  points: z.array(PortfolioPnlPointSchema),
  // Defaults keep payloads from servers that predate expiry windows parseable.
  expiryBasis: ExpiryBasisSchema.default('common_expiry'),
  riskWindows: z.array(ExpiryRiskWindowSchema).default([]),
});
export type PortfolioPnlCurve = z.infer<typeof PortfolioPnlCurveSchema>;

export const StrategyKindSchema = z.enum([
  'naked',
  'call_spread',
  'put_spread',
  'straddle',
  'strangle',
  'iron_condor',
  'iron_butterfly',
]);
export type StrategyKind = z.infer<typeof StrategyKindSchema>;

// Legs as sized inside the group. A leg larger than its pair appears here at
// the paired quantity, and its remainder shows up in another group.
export const StrategyGroupLegSchema = z.object({
  legId: z.string(),
  strike: z.number(),
  optionRight: z.enum(['call', 'put']),
  size: z.number(),
  entryPriceUsd: z.number(),
});
export type StrategyGroupLeg = z.infer<typeof StrategyGroupLegSchema>;

export const StrategyGroupSchema = z.object({
  groupId: z.string(),
  kind: StrategyKindSchema,
  underlying: z.string(),
  expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  legIds: z.array(z.string()),
  legs: z.array(StrategyGroupLegSchema),
  // Signed net entry premium: positive = net debit paid, negative = net
  // credit received. Sum over legs of entryPriceUsd * size, where size is
  // signed (positive long, negative short).
  netEntryPremiumUsd: z.number(),
  debitOrCredit: z.enum(['debit', 'credit', 'flat']),
  // Max profit / loss at expiry in closed form; null when the payoff is
  // unbounded in that direction (long/short calls, strangles).
  maxProfitUsd: z.number().nullable(),
  maxLossUsd: z.number().nullable(),
  breakEvenSpotsUsd: z.array(z.number()),
  grossDebitUsd: z.number().nonnegative(),
  grossCreditUsd: z.number().nonnegative(),
  totals: PortfolioTotalsSchema,
});
export type StrategyGroup = z.infer<typeof StrategyGroupSchema>;

// Close-now: what closing every leg right now as a taker on the holding venue's book would
// realize, after fees. Read-only analytics next to the mark-based P&L; never smoothed.
export const CloseNowLegStatusSchema = z.enum([
  'ok',
  // Book is too thin for the full size; the filled part is priced at its VWAP.
  'partial',
  // Long with an empty bid side: closable value is 0.
  'no_bid',
  // Short with an empty ask side: the leg cannot be bought back.
  'no_ask',
  // Holding venue has no depth book in this deployment yet.
  'unsupported_venue',
  'book_unavailable',
]);
export type CloseNowLegStatus = z.infer<typeof CloseNowLegStatusSchema>;

export const CloseNowUnavailableReasonSchema = z.enum([
  'loading',
  // Thalex refused the subscribe: the instrument is not listed, or the IP is at its
  // unauthenticated-connection limit (the feed does not tell the two apart).
  'rejected',
  'capacity',
  'unsynchronized',
  'crossed',
  'silent',
]);
export type CloseNowUnavailableReason = z.infer<typeof CloseNowUnavailableReasonSchema>;

export const CloseNowSpreadSchema = z.object({
  bidUsd: z.number().nullable(),
  askUsd: z.number().nullable(),
  // (ask − bid) / reference mark, in percent.
  widthPct: z.number().nullable(),
  // Median width over the recent sampling window; null until enough samples exist.
  typicalWidthPct: z.number().nullable(),
  // widthPct / typicalWidthPct: >1 means wider than this strike usually is.
  widthVsTypical: z.number().nullable(),
});
export type CloseNowSpread = z.infer<typeof CloseNowSpreadSchema>;

export const CloseNowPeakSchema = z.object({
  closeNowPnlUsd: z.number(),
  atMs: z.number().int(),
  // Mark P&L at the same moment, so a peak can be read against the mark that kept rising.
  markPnlUsd: z.number().nullable(),
});
export type CloseNowPeak = z.infer<typeof CloseNowPeakSchema>;

export const CloseNowLegSchema = z.object({
  liquidityAccess: z.enum(['api', 'interactive']).optional(),
  legId: z.string(),
  venue: VenueIdSchema.nullable(),
  instrument: z.string().nullable(),
  status: CloseNowLegStatusSchema,
  unavailableReason: CloseNowUnavailableReasonSchema.nullable(),
  side: z.enum(['buy', 'sell']),
  size: z.number().positive(),
  filledSize: z.number().nonnegative(),
  exitVwapUsd: z.number().nullable(),
  feesUsd: z.number().nonnegative(),
  // Cash from closing what the book fills, after fees: positive received, negative paid.
  exitCashUsd: z.number().nullable(),
  venueMarkUsd: z.number().nullable(),
  // Furthest limit price the venue accepts on the closing side (Thalex collar).
  collarLimitUsd: z.number().nullable(),
  markPnlUsd: z.number().nullable(),
  // Null when part of a short cannot be bought back: that slice has no executable price.
  closeNowPnlUsd: z.number().nullable(),
  exitCostUsd: z.number().nullable(),
  // exitCost / markPnl in percent, only when mark P&L is a gain.
  giveBackPct: z.number().nullable(),
  spread: CloseNowSpreadSchema.nullable(),
  // Values come from the last usable book; the current one is unsynchronized, crossed or silent.
  stale: z.boolean(),
  bookAgeMs: z.number().int().nonnegative().nullable(),
  peak: CloseNowPeakSchema.nullable(),
});
export type CloseNowLeg = z.infer<typeof CloseNowLegSchema>;

export const CloseNowAggregateSchema = z.object({
  markPnlUsd: z.number().nullable(),
  // Sum over legs with a close-now value; see pricedLegCount and complete.
  closeNowPnlUsd: z.number().nullable(),
  exitCostUsd: z.number().nullable(),
  giveBackPct: z.number().nullable(),
  exitCashUsd: z.number().nullable(),
  feesUsd: z.number().nonnegative(),
  legCount: z.number().int().nonnegative(),
  pricedLegCount: z.number().int().nonnegative(),
  // Every leg priced and fully closable, so exit cost and give-back are meaningful.
  complete: z.boolean(),
  stale: z.boolean(),
  peak: CloseNowPeakSchema.nullable(),
});
export type CloseNowAggregate = z.infer<typeof CloseNowAggregateSchema>;

export const CloseNowStrategySchema = CloseNowAggregateSchema.extend({
  groupId: z.string(),
});
export type CloseNowStrategy = z.infer<typeof CloseNowStrategySchema>;

export const PortfolioCloseNowSchema = z.object({
  computedAt: z.number().int(),
  legs: z.array(CloseNowLegSchema),
  strategies: z.array(CloseNowStrategySchema),
  portfolio: CloseNowAggregateSchema,
});
export type PortfolioCloseNow = z.infer<typeof PortfolioCloseNowSchema>;

export const PortfolioMetricsSchema = z.object({
  accountId: z.string(),
  generatedAt: z.number().int(),
  forwardDays: z.number().int().nonnegative(),
  totals: PortfolioTotalsSchema,
  deltaByUnderlying: z.array(DeltaExposureSchema).optional(),
  pnlCurve: PortfolioPnlCurveSchema,
  byStrike: z.array(VegaByStrikeRowSchema),
  byExpiry: z.array(ExpiryBucketRowSchema),
  breakEven: z.array(BreakEvenIvRowSchema),
  shockGrid: z.array(z.array(ShockGridCellSchema)),
  shockGridMeta: ShockGridMetaSchema,
  // Same axes as shockGrid but shocked from entry IV; each cell is the change from now.
  entryShockGrid: z.array(z.array(ShockGridCellSchema)).optional(),
  entryDrift: EntryVolDriftSchema.nullable().optional(),
  pnlAttribution: PnlAttributionSchema.nullable().optional(),
  strategies: z.array(StrategyGroupSchema),
  accounting: PortfolioAccountingSchema,
  linearPositions: z.array(LinearPositionSchema).default([]),
  // Null when the deployment has no order-book runtime (ORDER_BOOK=0).
  closeNow: PortfolioCloseNowSchema.nullable().optional(),
});
export type PortfolioMetrics = z.infer<typeof PortfolioMetricsSchema>;

export const PortfolioWsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    subscriptionId: z.string(),
    forwardDays: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal('unsubscribe'),
    subscriptionId: z.string(),
  }),
]);
export type PortfolioWsClientMessage = z.infer<typeof PortfolioWsClientMessageSchema>;

export const PortfolioWsServerMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    accountId: z.string(),
    serverTime: z.number().int(),
  }),
  z.object({
    type: z.literal('snapshot'),
    seq: z.number().int().nonnegative(),
    metrics: PortfolioMetricsSchema,
    positions: z.array(PositionLegSchema),
  }),
  z.object({
    type: z.literal('delta'),
    seq: z.number().int().nonnegative(),
    metrics: PortfolioMetricsSchema,
    changedLegIds: z.array(z.string()),
  }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    message: z.string(),
  }),
]);
export type PortfolioWsServerMessage = z.infer<typeof PortfolioWsServerMessageSchema>;
