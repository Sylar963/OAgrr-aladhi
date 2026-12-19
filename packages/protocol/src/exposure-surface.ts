import { VenueIdSchema } from './ws.js';
import {
  ExposureCoverageSchema,
  ExposureCandlesSchema,
  ExposureFlowSchema,
} from './exposure-frame.js';
import { z } from 'zod';
const model = z.enum(['flow', 'conventional', 'gross']);
const expiry = z.union([z.literal('nearest'), z.string().date()]);
export const ExposureQuerySchema = z
  .object({
    at: z.coerce.number().int().positive().safe().optional(),
    model: model.default('flow'),
    expiry: expiry.default('nearest'),
    underlying: z.literal('BTC').default('BTC'),
    venues: z.union([VenueIdSchema, z.literal('all')]).default('all'),
  })
  .strict();
const number = z.number().finite();
const nodes = z
  .object({
    crossings: z.array(number),
    directions: z.array(z.union([z.literal(-1), z.literal(1)])).optional(),
    peaks: z.array(number),
    troughs: z.array(number),
  })
  .refine((n) => !n.directions || n.directions.length === n.crossings.length);
const cell = z.object({
  gexUsdPerPct: number,
  charmBtcPerHour: number.nullable(),
  hedgeUsdPerHour: number.nullable(),
  flowShare: number.nullable(),
});
const history = z.array(z.object({ time: number, cells: z.array(cell.nullable()) })).max(12);
export const ExposureTimelineSchema = z.array(
  z.object({ observedAt: number.int().positive(), expiry: z.string().date() }),
);
export const ExposureResponseSchema = z
  .object({
    model,
    expiry: z.string().date(),
    expiryTs: number,
    expiries: z.array(z.string().date()),
    history: history.optional(),
    replay: z
      .object({
        candles: ExposureCandlesSchema,
        history,
      })
      .optional(),
    flow: ExposureFlowSchema.optional(),
    atmIv: number.nullable(),
    marks: z.array(z.object({ time: number, ivs: z.record(z.string(), number.positive()) })),
    estimated: z.boolean(),
    observedAt: number,
    chainAsOf: number,
    coverage: ExposureCoverageSchema.optional(),
    referenceSpot: number.nullable(),
    prices: z.array(number),
    staleQuotes: number,
    staleBooks: number,
    contracts: number,
    excluded: number,
    positions: z.array(z.object({ strike: number, btc: number })),
    columns: z
      .array(
        z.object({
          time: number,
          underResolved: z.boolean(),
          fallbackContracts: number,
          activeContracts: number,
          nodes: z.object({ gamma: nodes, charm: nodes }).nullable(),
          cells: z.array(cell.nullable()),
        }),
      )
      .min(1),
  })
  .refine((r) => r.columns.every((c) => c.cells.length === r.prices.length));
export type ExposureResponse = z.infer<typeof ExposureResponseSchema>;
