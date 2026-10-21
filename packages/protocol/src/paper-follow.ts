import { z } from 'zod';

export const PAPER_TRADE_FOLLOW_SAMPLE_MS = 10 * 60_000;

const FollowLegSchema = z.object({
  expiry: z.string(),
  strike: z.number(),
  optionRight: z.enum(['call', 'put']),
  /** Signed base quantity at entry; negative is short. */
  entryQuantity: z.number(),
});

const FollowPointSchema = z.object({
  ts: z.number().int(),
  /** Underlying spot (the paper settlement reference), else the venue chain's forward. */
  underlyingUsd: z.number().nullable(),
  /** Trade P&L if every leg were valued at its mark. */
  pnlMarkUsd: z.number().nullable(),
  /** Trade P&L if every leg were closed now at the touch (ask for shorts, bid for longs) plus taker fees. */
  pnlCloseUsd: z.number().nullable(),
});

export const PaperTradeFollowSchema = z.object({
  tradeId: z.string(),
  underlying: z.string(),
  label: z.string(),
  strategyName: z.string(),
  status: z.enum(['open', 'closed']),
  openedAt: z.number().int(),
  /** Settlement instant of the latest-expiring leg (08:00 UTC on its expiry date). */
  expiryAt: z.number().int().nullable(),
  sampleIntervalMs: z.number().int(),
  legs: z.array(FollowLegSchema),
  /** Net option premium received at entry (positive = credit), before fees. */
  entryPremiumUsd: z.number(),
  entryFeesUsd: z.number(),
  points: z.array(FollowPointSchema),
  worst: z
    .object({ ts: z.number().int(), pnlUsd: z.number(), underlyingUsd: z.number().nullable() })
    .nullable(),
  settlement: z
    .object({
      ts: z.number().int(),
      priceUsd: z.number(),
      source: z.string(),
      pnlUsd: z.number(),
      /** Final P&L as a fraction of the entry premium; null for debit trades. */
      keptFraction: z.number().nullable(),
    })
    .nullable(),
});

export type PaperTradeFollowDto = z.infer<typeof PaperTradeFollowSchema>;
