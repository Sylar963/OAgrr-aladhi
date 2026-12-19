import {
  auditExposure,
  exposureMarks,
  exposurePanels,
  computeExposureSurface,
  computeLiveExposure,
  type ExposureModel,
} from '@oggregator/core';
import type { ExposureArchive } from '@oggregator/db';
import {
  ExposureResponseSchema,
  type ExposureResponse,
  type ExposureFrame,
} from '@oggregator/protocol';
import { ResponseCache } from './response-cache.js';

export function exposureReplay(archive: Pick<ExposureArchive, 'timeline' | 'readAt'>) {
  const frames = new ResponseCache<ExposureFrame>(120000, 32);
  const read = (at: number, expiry: string) =>
    frames.get(expiry + ':' + at, () => archive.readAt(at, expiry));
  const cache = new ResponseCache<ExposureResponse>(60000, 12);
  return async (at: number, expiry: string, model: ExposureModel) => {
    const entries = (await archive.timeline()).filter(
      (e) => e.observedAt <= at && (expiry === 'nearest' || e.expiry === expiry),
    );
    const selected = entries.at(-1);
    if (!selected || at - selected.observedAt >= 300000) return null;
    return cache
      .get(selected.expiry + ':' + selected.observedAt + ':' + model, async () => {
        const frame = await read(selected.observedAt, selected.expiry);
        const expiryTs = Math.min(...frame.contracts.map((c) => c.expiryTs));
        const surface = await computeLiveExposure(frame, model);
        const history = [];
        const marks = [];
        for (const entry of entries
          .slice(0, -1)
          .filter((e) => e.expiry === selected.expiry && e.observedAt > frame.observedAt - 3600000)
          .slice(-12)) {
          const prior = await read(entry.observedAt, entry.expiry).catch(() => null);
          if (!prior || prior.venue !== frame.venue) continue;
          marks.push(exposureMarks(prior));
          const row = historyRow(prior, surface.prices, model);
          if (row) history.push(row);
        }
        const audit = auditExposure(frame);
        return ExposureResponseSchema.parse({
          ...surface,
          ...exposurePanels(frame, surface.referenceSpot, marks),
          ...audit,
          expiryTs,
          chainAsOf: frame.chainAsOf,
          expiries: [frame.expiry],
          estimated: frame.contracts.some((c) => c.expiryEstimated),
          excluded: audit.contracts - surface.columns[0]!.activeContracts,
          replay: {
            history,
            candles: (frame.candles ?? []).filter((c) => c.timestamp + 60000 <= frame.observedAt),
          },
        });
      })
      .then((result) => (at < result.expiryTs ? result : null));
  };
}

export function historyRow(prior: ExposureFrame, prices: readonly number[], model: ExposureModel) {
  if (!prices.length) return null;
  const times = [prior.observedAt];
  const base = computeExposureSurface(prior, { model, times, moves: [0] }).referenceSpot;
  if (!base) return null;
  const moves = prices.map((p) => p / base - 1);
  const slice = computeExposureSurface(prior, { model, moves, times }).columns[0]!;
  return {
    time: prior.observedAt,
    cells: slice.cells.map((c, i) => (Math.abs(moves[i]!) <= 0.20000001 ? c : null)),
  };
}
