import { exposureArchive } from '../exposure-recorder.js';
import { exposureReplay } from '../exposure-replay.js';
import {
  type TradeEvent,
  exposureFlow,
  exposurePanels,
  exposureMarks,
  captureExposure,
  computeLiveExposure,
  getAdapter,
} from '@oggregator/core';
import {
  ExposureQuerySchema,
  ExposureResponseSchema,
  type ExposureResponse,
} from '@oggregator/protocol';
import type { FastifyInstance } from 'fastify';
import { bookLookup } from '../dealer-book-lookup.js';
import { ResponseCache } from '../response-cache.js';

export async function exposureSurfaceRoute(
  app: FastifyInstance,
  opts: { trades?: () => TradeEvent[] },
) {
  const cache = new ResponseCache<ExposureResponse>(14000, 24);
  const frames = new ResponseCache<ReturnType<typeof captureExposure>>(12000, 12);
  const marks = new ResponseCache<ReturnType<typeof exposureMarks>[]>(60000, 12);
  const listings = new ResponseCache<string[]>(15000, 1);
  const replay = exposureReplay(exposureArchive);
  app.get('/exposure-surface/timeline', async () => exposureArchive.timeline());
  app.get('/exposure-surface', async (req, reply) => {
    const query = ExposureQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid BTC exposure scope' });
    const { model, expiry: requested } = query.data;
    try {
      if (query.data.at !== undefined) {
        const result = await replay(query.data.at, requested, model);
        return result ?? reply.code(404).send({ error: 'No recorded frame at this time' });
      }
      const adapter = getAdapter('deribit');
      const dates = await listings.get('BTC', async () =>
        [...(await adapter.listExpiries('BTC'))].sort(),
      );
      const expiries = dates.filter((date) => Date.parse(date + 'T08:00:00Z') > Date.now());
      const expiry = requested === 'nearest' ? expiries[0] : requested;
      if (!expiry || !expiries.includes(expiry))
        return reply.code(404).send({ error: 'Expiry unavailable' });
      const result = await cache.get(expiry + model, async () => {
        const { frame, audit } = await frames.get(expiry, async () => {
          const chain = await adapter.fetchOptionChain({ underlying: 'BTC', expiry });
          const capture = captureExposure(chain, bookLookup, Date.now());
          capture.frame.flow = exposureFlow(capture.frame, opts.trades?.() ?? []);
          return capture;
        });
        const surface = await computeLiveExposure(frame, model);
        const prior = await marks
          .get(expiry, async () => {
            const entries = (await exposureArchive.timeline()).filter(
              (e) =>
                e.expiry === expiry &&
                e.observedAt < frame.observedAt &&
                e.observedAt >= frame.observedAt - 3600000,
            );
            const samples = [];
            for (const e of entries.slice(-12)) {
              const saved = await exposureArchive.readAt(e.observedAt, expiry).catch(() => null);
              if (saved) samples.push(exposureMarks(saved));
            }
            return samples;
          })
          .catch(() => []);
        const first = surface.columns[0]!;
        return ExposureResponseSchema.parse({
          ...surface,
          ...exposurePanels(frame, surface.referenceSpot, prior),
          ...audit,
          expiries,
          chainAsOf: frame.chainAsOf,
          expiryTs: Math.min(...frame.contracts.map((c) => c.expiryTs)),
          estimated: frame.contracts.some((c) => c.expiryEstimated),
          excluded: audit.contracts - first.activeContracts,
          positions: first.cells.some(Boolean) ? surface.positions : [],
        });
      });
      if (result.expiryTs <= Date.now()) {
        cache.clear();
        frames.clear();
        return reply.code(409).send({ error: 'Expiry rolled' });
      }
      return { ...result, expiries };
    } catch (err) {
      req.log.warn({ err }, 'BTC exposure unavailable');
      return reply.code(502).send({ error: 'Exposure feed unavailable' });
    }
  });
}
