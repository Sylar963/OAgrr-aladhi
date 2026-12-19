import { z } from 'zod';

const timestamp = z.number().int().positive();
export const ExposureCandlesSchema = z
  .array(
    z.object({
      timestamp,
      open: z.number().positive(),
      close: z.number().positive(),
      low: z.number().positive(),
      high: z.number().positive(),
    }),
  )
  .max(65);
export const ExposureFlowSchema = z.object({
  used: z.number().int().nonnegative(),
  excluded: z.number().int().nonnegative(),
  buckets: z
    .array(
      z.object({
        time: timestamp,
        btc: z.number().finite(),
        count: z.number().int().nonnegative(),
      }),
    )
    .length(12),
});
export const ExposureFrameSchema = z.object({
  candles: ExposureCandlesSchema.optional(),
  flow: ExposureFlowSchema.optional(),
  version: z.literal(1),
  venue: z.literal('deribit'),
  underlying: z.literal('BTC'),
  observedAt: timestamp,
  chainAsOf: timestamp,
  expiry: z.string().date(),
  contracts: z
    .array(
      z.object({
        symbol: z.string().min(1),
        exchangeSymbol: z.string().min(1),
        strike: z.number().positive(),
        right: z.enum(['call', 'put']),
        expiryTs: timestamp,
        expiryEstimated: z.boolean(),
        contractSize: z.number().positive().nullable(),
        quoteTs: timestamp.nullable(),
        spot: z.number().positive().nullable(),
        forward: z.number().positive().nullable(),
        markIv: z.number().nonnegative().nullable(),
        oi: z.number().nonnegative().nullable(),
        book: z
          .object({
            dealerContracts: z.number(),
            flowContracts: z.number().nonnegative(),
            lastOi: z.number().nonnegative(),
            lastSnapshotTs: timestamp,
          })
          .nullable(),
      }),
    )
    .min(1),
});
export type ExposureFrame = z.infer<typeof ExposureFrameSchema>;
