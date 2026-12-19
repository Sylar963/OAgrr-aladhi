import { exposureArchive } from '../exposure-recorder.js';
import { exposureReplay, historyRow } from '../exposure-replay.js';
import {
  auditExposure,
  exposurePanels,
  exposureMarks,
  computeLiveExposure,
} from '@oggregator/core';
import {
  ExposureQuerySchema,
  ExposureResponseSchema,
  type ExposureResponse,
  type ExposureFrame,
} from '@oggregator/protocol';
import type { FastifyInstance } from 'fastify';
import { ExposureSource } from '../exposure-source.js';
import { ResponseCache } from '../response-cache.js';

export async function exposureSurfaceRoute(
  app: FastifyInstance,
  opts: { source?: ExposureSource },
) {
  const cache = new ResponseCache<ExposureResponse>(2500, 24);
  const source = opts.source ?? new ExposureSource(() => []);
  const recordings = new ResponseCache<ExposureFrame[]>(60000, 3);

  const replay = exposureReplay(exposureArchive);
  app.get('/exposure-surface/timeline', async () => exposureArchive.timeline());
  app.get('/exposure-surface', async (req, reply) => {
    const query = ExposureQuerySchema.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid BTC exposure scope' });
    const { model, expiry: requested } = query.data;
    try {
      if (query.data.at !== undefined) {
        if (query.data.venues !== 'all')
          return reply.code(400).send({ error: 'Replay uses the recorded venue scope' });
        if (query.data.at > Date.now())
          return reply.code(404).send({ error: 'No recorded frame at this time' });
        const result = await replay(query.data.at, requested, model);
        return result ?? reply.code(404).send({ error: 'No recorded frame at this time' });
      }
      const scope = query.data.venues;
      const { expiries } = await source.dates(scope);
      const expiry = requested === 'nearest' ? expiries[0] : requested;
      if (!expiry || !expiries.includes(expiry))
        return reply.code(404).send({ error: 'Expiry unavailable' });
      const result = await cache.get(scope + expiry + model, async () => {
        const frame = await source.snapshot(scope, expiry);
        const audit = auditExposure(frame);
        const surface = await computeLiveExposure(frame, model);
        const savedFrames = await recordings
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
              if (saved) samples.push(saved);
            }
            return samples;
          })
          .catch(() => []);
        const history = [];
        const prior = [];
        for (const saved of savedFrames) {
          if (saved.observedAt >= frame.observedAt || saved.observedAt < frame.observedAt - 3600000)
            continue;
          if (scope === 'all' && saved.venue !== 'all') continue;
          const contracts =
            scope === 'all'
              ? saved.contracts
              : saved.contracts.filter((c) => (c.venue ?? saved.venue) === scope);
          if (!contracts.length) continue;
          const sample = { ...saved, contracts };
          prior.push(exposureMarks(sample));
          const row = historyRow(sample, surface.prices, model);
          if (row) history.push(row);
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        const first = surface.columns[0]!;
        return ExposureResponseSchema.parse({
          ...surface,
          history,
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

        return reply.code(409).send({ error: 'Expiry rolled' });
      }
      return { ...result, expiries };
    } catch (err) {
      req.log.warn({ err }, 'BTC exposure unavailable');
      return reply.code(502).send({ error: 'Exposure feed unavailable' });
    }
  });
}
