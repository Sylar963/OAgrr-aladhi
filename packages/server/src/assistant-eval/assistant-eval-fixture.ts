import {
  BreakEvenIvRowSchema,
  ExchangePortfolioVenueSchema,
  ExpiryBasisSchema,
  ExpiryBucketRowSchema,
  ExpiryRiskWindowSchema,
  PortfolioAccountingSchema,
  PortfolioAssistantMemoryCategorySchema,
  PortfolioAssistantHistoryAuditSchema,
  PortfolioAssistantMessageSchema,
  PortfolioPnlCurveStatusSchema,
  PortfolioSourceSchema,
  PortfolioTotalsSchema,
  ShockGridMetaSchema,
  StrategyGroupSchema,
  VegaByStrikeRowSchema,
} from '@oggregator/protocol';
import { z } from 'zod';

import type { PortfolioAssistantContext } from '../portfolio-assistant-context-builder.js';

interface ForeignSchema<T> {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { message: string } };
}

// @oggregator/protocol is built on Zod 3, whose schemas cannot be nested in Zod 4 objects.
function protocol<T>(schema: ForeignSchema<T>) {
  return z.unknown().transform((value, context): T => {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    context.addIssue({ code: 'custom', message: parsed.error.message });
    return z.NEVER;
  });
}

const nullableNumber = z.number().nullable();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionRight = z.enum(['call', 'put']);

const CompactChainRowSchema = z.object({
  strike: z.number(),
  side: optionRight,
  bestBidUsd: nullableNumber,
  bestBidVenue: z.string().nullable(),
  bestBidSize: nullableNumber,
  bestAskUsd: nullableNumber,
  bestAskVenue: z.string().nullable(),
  bestAskSize: nullableNumber,
  medianMidUsd: nullableNumber,
  medianMarkIv: nullableNumber,
  delta: nullableNumber,
  gamma: nullableNumber,
  thetaUsdPerDay: nullableNumber,
  vegaUsd: nullableNumber,
  openInterestContracts: nullableNumber,
  volume24hContracts: nullableNumber,
  quotingVenues: z.number().int().nonnegative(),
});

const CompactChainSchema = z.object({
  underlying: z.string(),
  expiry: isoDate,
  expiryIso: z.string().nullable(),
  daysToExpiry: z.number(),
  stats: z.object({
    forwardPriceUsd: nullableNumber,
    indexPriceUsd: nullableNumber,
    atmStrike: nullableNumber,
    atmIv: nullableNumber,
    skew25d: nullableNumber,
    bfly25d: nullableNumber,
    putCallOiRatio: nullableNumber,
    totalOiUsd: nullableNumber,
  }),
  strikeFilter: z.object({ minStrike: nullableNumber, maxStrike: nullableNumber }),
  strikesAvailable: z.number().int().nonnegative(),
  strikesReturned: z.number().int().nonnegative(),
  rows: z.array(CompactChainRowSchema),
  units: z.string(),
});

const CompactSurfaceSchema = z.object({
  underlying: z.string(),
  termStructure: z.string().nullable(),
  rows: z.array(
    z.object({
      expiry: isoDate,
      daysToExpiry: z.number(),
      iv10dPut: nullableNumber,
      iv25dPut: nullableNumber,
      ivAtm: nullableNumber,
      iv25dCall: nullableNumber,
      iv10dCall: nullableNumber,
      riskReversal25d: nullableNumber,
      butterfly25d: nullableNumber,
      venueAtmIv: z.record(z.string(), z.number()).exactOptional(),
    }),
  ),
});

const RiskContributorSchema = z.object({
  key: z.string(),
  dimension: z.enum(['strike', 'expiry']),
  expiry: isoDate,
  strike: nullableNumber,
  optionRight: optionRight.nullable(),
  metric: z.enum(['delta', 'gamma', 'vega', 'theta', 'vanna', 'volga']),
  value: z.number(),
});

const PayoffFactsSchema = z.object({
  status: protocol(PortfolioPnlCurveStatusSchema),
  underlying: z.string().nullable(),
  currentSpotUsd: nullableNumber,
  breakEvenPricesUsd: z.array(z.number()),
  maxProfitUsd: nullableNumber,
  maxLossUsd: nullableNumber,
  upsideBounded: z.boolean(),
  downsideBounded: z.boolean(),
  points: z.array(
    z.object({
      underlyingPriceUsd: z.number(),
      nowPnlUsd: z.number(),
      forwardPnlUsd: nullableNumber.exactOptional(),
      expiryPnlUsd: z.number(),
    }),
  ),
  expiryBasis: protocol(ExpiryBasisSchema),
});

const GammaLevelSchema = z.object({
  strike: z.number(),
  gexUsdMillions: nullableNumber,
  distancePct: z.number(),
});
const PriceLevelSchema = z.object({
  priceUsd: z.number(),
  distancePct: z.number(),
  activity: z.number(),
});
const OiLevelSchema = z.object({ strike: z.number(), openInterestContracts: z.number() });

const BookVsMarketFactsSchema = z.object({
  underlying: z.string(),
  spotUsd: z.number(),
  expiryOutlook: z.array(
    z.object({
      until: isoDate,
      daysToExpiry: z.number(),
      atmIv: nullableNumber,
      atmIvSource: z.enum(['expiry', 'interpolated', 'nearest']).nullable(),
      expectedMovePct: nullableNumber,
      expectedRangeUsd: z.object({ low: z.number(), high: z.number() }).nullable(),
      breakevens: z.array(
        z.object({
          spotUsd: z.number(),
          movePct: z.number(),
          insideExpectedRange: z.boolean().nullable(),
          probabilityAbove: nullableNumber,
        }),
      ),
      profitZones: z
        .array(z.object({ fromSpotUsd: nullableNumber, toSpotUsd: nullableNumber }))
        .nullable(),
      profitProbability: nullableNumber,
    }),
  ),
  gammaLevels: z
    .object({
      netGexUsdMillions: nullableNumber,
      positive: z.array(GammaLevelSchema),
      negative: z.array(GammaLevelSchema),
    })
    .nullable(),
  priceLevels: z
    .object({
      lookbackDays: z.number(),
      support: z.array(PriceLevelSchema),
      resistance: z.array(PriceLevelSchema),
    })
    .nullable(),
  openInterestLevels: z.array(
    z.object({ expiry: isoDate, calls: z.array(OiLevelSchema), puts: z.array(OiLevelSchema) }),
  ),
  heldLegOdds: z.array(
    z.object({
      expiry: isoDate,
      strike: z.number(),
      right: optionRight,
      breakEvenUsd: z.number(),
      impliedProbBeyondStrike: z.number(),
      historicalProbBeyondStrike: nullableNumber,
      historicalWindows: z.number().int(),
    }),
  ),
  notes: z.array(z.string()),
});

const RiskBudgetFactsSchema = z.object({
  riskWindows: z.array(protocol(ExpiryRiskWindowSchema)),
  worstLossUsd: nullableNumber,
  unboundedAfter: z.string().nullable(),
  uncoveredShorts: z.array(
    z.object({
      legId: z.string(),
      expiry: isoDate,
      strike: z.number(),
      right: optionRight,
      size: z.number().positive(),
    }),
  ),
  note: z.string(),
});

const PortfolioAssistantContextSchema = z.object({
  headline: z.object({
    asOf: z.string(),
    underlying: z.string().nullable(),
    spotUsd: nullableNumber,
    unrealizedPnlUsd: nullableNumber,
    netDeltaCoin: nullableNumber,
    netThetaUsd: nullableNumber,
    netVegaUsd: nullableNumber,
    openLegCount: z.number().int().nonnegative(),
    nearestExpiry: isoDate.nullable(),
  }),
  schemaVersion: z.literal(1),
  source: protocol(PortfolioSourceSchema),
  underlying: z.string().nullable(),
  portfolioRef: z.string().regex(/^pref_[A-Za-z0-9_-]+$/),
  toolHints: z.array(z.string()),
  riskBudgetFacts: RiskBudgetFactsSchema,
  forwardDays: z.number().int().nonnegative(),
  generatedAt: z.number().int().nonnegative(),
  dataFreshness: z.object({
    state: z.enum(['fresh', 'stale', 'partial']),
    staleAfterMs: z.number().int().positive(),
    explanation: z.string().nullable(),
  }),
  positions: z.array(
    z.object({
      legId: z.string(),
      underlying: z.string(),
      expiry: isoDate,
      strike: z.number(),
      optionRight,
      size: z.number(),
      entryPriceUsd: z.number(),
      entryIv: nullableNumber,
      currentMarkUsd: nullableNumber,
      currentIv: nullableNumber,
      currentIvIsModel: z.boolean(),
    }),
  ),
  totals: protocol(PortfolioTotalsSchema).nullable(),
  expiryFacts: z.array(protocol(ExpiryBucketRowSchema)),
  strikeFacts: z.array(protocol(VegaByStrikeRowSchema)),
  strategyFacts: z.array(protocol(StrategyGroupSchema)),
  breakEvenFacts: z.array(protocol(BreakEvenIvRowSchema)),
  payoffFacts: PayoffFactsSchema,
  horizonScenarios: z
    .object({
      status: protocol(PortfolioPnlCurveStatusSchema),
      underlying: z.string().nullable(),
      currentSpotUsd: nullableNumber,
      ivAssumption: z.literal('current_iv_held_constant'),
      horizonsDays: z.array(z.number()),
      spotMovesPct: z.array(z.number()),
      cells: z.array(
        z.object({
          horizonDays: z.number(),
          spotMovePct: z.number(),
          spotUsd: z.number(),
          pnlUsd: z.number(),
          pnlByExpiryUsd: z.record(z.string(), z.number()),
        }),
      ),
    })
    .nullable(),
  marketFacts: z.object({
    underlyings: z.array(
      z.object({
        underlying: z.string(),
        overview: z.record(z.string(), z.unknown()).nullable(),
        termStructure: CompactSurfaceSchema.nullable(),
        heldExpiryChains: z.array(CompactChainSchema),
      }),
    ),
    unavailable: z.array(z.string()),
  }),
  shockFacts: z
    .object({
      rowsAtmShiftVolPts: z.array(z.number()),
      columnsSkewShiftPerLogK: z.array(z.number()),
      totalPnlUsd: z.array(z.array(z.number())),
      meta: protocol(ShockGridMetaSchema),
    })
    .nullable(),
  accountingFacts: protocol(PortfolioAccountingSchema).nullable(),
  historyAuditFacts: protocol(PortfolioAssistantHistoryAuditSchema).optional(),
  tradeHistoryFacts: z
    .object({
      venue: protocol(ExchangePortfolioVenueSchema),
      underlying: z.string().nullable(),
      trades: z.array(
        z.object({
          tradedAt: z.string(),
          instrument: z.string(),
          side: z.enum(['buy', 'sell']),
          amount: z.number(),
          priceUsd: z.number(),
          premiumUsd: z.number(),
          feeUsd: nullableNumber,
          realizedPnlUsd: nullableNumber,
          liquidityRole: z.enum(['maker', 'taker']).nullable(),
          orderId: z.string().nullable(),
        }),
      ),
      truncated: z.boolean(),
      totals: z.object({
        scope: z.string(),
        fillCount: z.number().int().nonnegative(),
        firstFillAt: z.string().nullable(),
        lastFillAt: z.string().nullable(),
        feesUsd: z.number(),
        fillsWithoutFee: z.number().int().nonnegative(),
        premiumBoughtUsd: z.number(),
        premiumSoldUsd: z.number(),
        netPremiumPaidUsd: z.number(),
        realizedPnlUsd: nullableNumber,
        fillsWithRealizedPnl: z.number().int().nonnegative(),
        fillsWithoutRealizedPnl: z.number().int().nonnegative(),
        recentFees: z.array(
          z.object({
            fills: z.number().int().positive(),
            feesUsd: z.number(),
            fillsWithoutFee: z.number().int().nonnegative(),
          }),
        ),
        byInstrument: z.array(
          z.object({
            instrument: z.string(),
            fills: z.number().int().positive(),
            netAmount: z.number(),
            feesUsd: z.number(),
            premiumBoughtUsd: z.number(),
            premiumSoldUsd: z.number(),
            realizedPnlUsd: nullableNumber,
            fillsWithoutRealizedPnl: z.number().int().nonnegative(),
          }),
        ),
        instrumentsOmitted: z.number().int().nonnegative(),
      }),
    })
    .nullable(),
  // Fixtures written before the levels block have no field; their contexts carry none.
  bookVsMarketFacts: BookVsMarketFactsSchema.nullable().default(null),
  accountEquityFacts: z
    .object({
      venue: z.enum(['thalex', 'paradex']),
      venueAccount: z.string().optional(),
      maintenanceMarginUsd: z.number().nullable().optional(),
      totalCollateralUsd: z.number().nullable().optional(),
      network: z.enum(['mainnet', 'testnet']),
      asOf: z.string(),
      basis: z.string(),
      equityUsd: z.number(),
      cashUsd: z.number().nullable(),
      unrealisedPnlUsd: z.number().nullable(),
      sessionRealisedPnlUsd: nullableNumber,
      marginUsd: nullableNumber,
      requiredMarginUsd: nullableNumber,
      remainingMarginUsd: nullableNumber,
      cash: z.array(
        z.object({
          asset: z.string(),
          balance: z.number(),
          indexPriceUsd: nullableNumber,
          valueUsd: nullableNumber,
        }),
      ),
      dailyEquity: z.array(z.object({ at: z.string(), equityUsd: z.number() })),
      transactions: z.array(
        z.object({
          at: z.string(),
          type: z.string().nullable(),
          asset: z.string(),
          amount: z.number(),
          instrument: z.string().nullable(),
          balanceAfter: nullableNumber,
          description: z.string().nullable(),
        }),
      ),
      transactionsTruncated: z.boolean(),
      windowDays: z.number().int().positive(),
    })
    .nullable()
    .default(null),
  // Fixtures written before per-user memory have no field; they describe a user with none.
  userMemoryFacts: z
    .object({
      items: z.array(
        z.object({
          category: z.enum(PortfolioAssistantMemoryCategorySchema.options),
          text: z.string().min(1).max(200),
        }),
      ),
      updatedAt: z.string(),
    })
    .nullable()
    .default(null),
  topContributors: z.object({
    delta: z.array(RiskContributorSchema),
    gamma: z.array(RiskContributorSchema),
    vega: z.array(RiskContributorSchema),
    theta: z.array(RiskContributorSchema),
    vanna: z.array(RiskContributorSchema),
    volga: z.array(RiskContributorSchema),
  }),
  limitations: z.array(z.string()),
});

export const AssistantEvalExpectedNumberSchema = z.object({
  label: z.string().min(1),
  value: z.number(),
  tolerance: z.number().nonnegative(),
  source: z.string().min(1),
});
export type AssistantEvalExpectedNumber = z.infer<typeof AssistantEvalExpectedNumberSchema>;

export const AssistantEvalRequiredMentionSchema = z.object({
  label: z.string().min(1),
  anyOf: z.array(z.string().min(1)).min(1),
});
export type AssistantEvalRequiredMention = z.infer<typeof AssistantEvalRequiredMentionSchema>;

export const AssistantEvalExpectSchema = z.object({
  numbers: z.array(AssistantEvalExpectedNumberSchema),
  requiredMentions: z.array(AssistantEvalRequiredMentionSchema),
  requiredTools: z.array(z.string().min(1)),
  mustProposeStructure: z.boolean(),
  // The question asks for a new trade: closing or re-pricing held legs alone is not a proposal.
  requireNewLeg: z.boolean().default(false),
  bannedPhrases: z.array(z.string().min(1)),
  maxChars: z.number().int().positive(),
});
export type AssistantEvalExpect = z.infer<typeof AssistantEvalExpectSchema>;

export const AssistantEvalScenarioSchema = z.enum([
  'reference_diagonal',
  'budget_trade',
  'horizon_lookup',
  'trade_history',
  'market_tools',
  'stale_history',
  'infeasible_budget',
]);

export const AssistantEvalFixtureSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  description: z.string().min(1),
  scenario: AssistantEvalScenarioSchema,
  question: z.string().trim().min(1).max(4_000),
  history: z.array(protocol(PortfolioAssistantMessageSchema)),
  context: PortfolioAssistantContextSchema,
  expect: AssistantEvalExpectSchema,
  provenance: z.object({
    generator: z.string().min(1),
    nowIso: z.string(),
    notes: z.array(z.string()),
  }),
});
export type AssistantEvalFixture = z.infer<typeof AssistantEvalFixtureSchema>;

export function fixtureContext(fixture: AssistantEvalFixture): PortfolioAssistantContext {
  return fixture.context;
}
