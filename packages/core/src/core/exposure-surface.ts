import type { ExposureFrame } from '@oggregator/protocol';
import { dealerGammaContracts } from './dealer-book.js';
import { bsGamma, GEX_PER_PCT_MOVE, GEX_PROFILE_MOVES } from './gex-profile.js';

const HOUR = 3600000;
const YEAR = 365 * 24 * HOUR;

export type ExposureModel = 'flow' | 'conventional' | 'gross';
export interface SurfaceOptions {
  model?: ExposureModel;
  moves?: readonly number[];
  times?: readonly number[];
}

function grid(start: number, end: number) {
  const times = [];
  for (let t = start; t < end; t += 300000) times.push(t);
  times.push(end);
  return times;
}

function ordered(values: readonly number[], min: number, maxCount: number) {
  if (
    !values.length ||
    values.length > maxCount ||
    values.some((v, i) => !Number.isFinite(v) || v < min || (i > 0 && v <= values[i - 1]!))
  )
    throw new RangeError('Invalid exposure grid');
}

export function exposureNodes(prices: readonly number[], values: readonly number[]) {
  const crossings: number[] = [];
  const peaks: number[] = [];
  const troughs: number[] = [];
  for (let i = 1; i < values.length; i++) {
    const a = values[i - 1]!,
      b = values[i]!,
      c = values[i + 1];
    if (Math.sign(a) * Math.sign(b) < 0)
      crossings.push(prices[i - 1]! + (prices[i]! - prices[i - 1]!) * (a / (a - b)));
    if (c === undefined) continue;
    if (b === 0 && Math.sign(a) * Math.sign(c) < 0) crossings.push(prices[i]!);
    if (b > a && b > c) peaks.push(prices[i]!);
    if (b < a && b < c) troughs.push(prices[i]!);
  }
  return { crossings, peaks, troughs };
}

function prepareSurface(frame: ExposureFrame, options: SurfaceOptions = {}) {
  const model = options.model ?? 'flow';
  const moves = options.moves ?? GEX_PROFILE_MOVES;
  const end = Math.min(
    frame.observedAt + 6 * HOUR,
    Math.max(frame.observedAt, ...frame.contracts.map((c) => c.expiryTs)),
  );
  const times = options.times ?? grid(frame.observedAt, end);
  ordered(moves, -1 + Number.EPSILON, 1001);
  ordered(times, frame.observedAt, 577);
  const skipped = {
    expired: 0,
    missingOi: 0,
    missingIv: 0,
    missingPrice: 0,
    missingSize: 0,
    future: 0,
    staleBook: 0,
  };
  const legs = frame.contracts.flatMap((c) => {
    if (c.expiryTs <= frame.observedAt) {
      skipped.expired++;
      return [];
    }
    if (frame.chainAsOf > frame.observedAt || (c.quoteTs ?? 0) > frame.observedAt) {
      skipped.future++;
      return [];
    }
    if (c.oi === null) {
      skipped.missingOi++;
      return [];
    }
    if (!c.markIv) {
      skipped.missingIv++;
      return [];
    }
    if (!c.spot || !c.forward) {
      skipped.missingPrice++;
      return [];
    }
    if (!c.contractSize) {
      skipped.missingSize++;
      return [];
    }
    const stale = c.book && frame.observedAt - c.book.lastSnapshotTs > HOUR / 2;
    if (stale && model === 'flow') skipped.staleBook++;
    const book =
      model === 'flow' &&
      !stale &&
      c.book &&
      c.book.lastOi > 0 &&
      c.book.lastSnapshotTs <= frame.observedAt
        ? c.book
        : null;
    const retained = book ? Math.min(1, c.oi / book.lastOi) : 0;
    const qty =
      model === 'gross'
        ? c.oi
        : book
          ? book.dealerContracts * retained +
            dealerGammaContracts(undefined, Math.max(0, c.oi - book.lastOi), c.right)
          : dealerGammaContracts(undefined, c.oi, c.right);
    return [
      {
        spot: c.spot,
        forward: c.forward,
        iv: c.markIv,
        strike: c.strike,
        expiry: c.expiryTs,
        btc: c.oi === 0 ? 0 : qty * c.contractSize,
        matched: !!book,
        fallback: !book || book.lastOi < c.oi,
        oi: c.oi,
        flow: book && c.oi > 0 ? Math.min(1, (book.flowContracts * retained) / c.oi) : 0,
      },
    ];
  });
  const referenceSpot =
    legs[0]?.spot ??
    frame.contracts.find(
      (c) => c.spot && (c.quoteTs ?? 0) <= frame.observedAt && frame.chainAsOf <= frame.observedAt,
    )?.spot ??
    null;
  const prices = referenceSpot === null ? [] : moves.map((m) => referenceSpot * (1 + m));
  const positions = new Map<number, number>();
  for (const leg of legs) positions.set(leg.strike, (positions.get(leg.strike) ?? 0) + leg.btc);
  const column = (time: number) => {
    const active = legs.filter((l) => l.expiry > time);
    const unavailable =
      !active.length || (model === 'flow' && !active.some((l) => l.matched && l.oi > 0));
    const cells = (referenceSpot === null ? [] : moves).map((move) => {
      if (unavailable) return null;
      let gamma = 0,
        charm = 0,
        hedge = 0,
        gross = 0,
        attributed = 0;
      for (const leg of active) {
        const spot = leg.spot * (1 + move),
          forward = leg.forward * (1 + move);
        const remaining = leg.expiry - time;
        const years = remaining / YEAR;
        const g = bsGamma(forward, leg.strike, leg.iv, years);
        const contribution = leg.btc * g * spot * spot * GEX_PER_PCT_MOVE;
        gamma += contribution;
        gross += Math.abs(contribution);
        attributed += Math.abs(contribution) * leg.flow;
        // At fixed forward, call and put deltas differ by a constant. Calendar charm is phi(d1)*d2/(2*T).
        const vol = leg.iv * Math.sqrt(years);
        const d2 = Math.log(forward / leg.strike) / vol - vol / 2;
        const rate = (leg.btc * g * forward * vol * d2 * HOUR) / (2 * remaining);
        charm += rate;
        hedge -= rate * spot;
      }
      if (![gamma, charm, hedge, gross, attributed].every(Number.isFinite)) return null;
      return {
        gexUsdPerPct: gamma,
        charmBtcPerHour: model === 'gross' ? null : charm,
        hedgeUsdPerHour: model === 'gross' ? null : hedge,
        flowShare: model === 'flow' && gross > 0 ? attributed / gross : null,
      };
    });
    const nodes =
      !unavailable && model !== 'gross' && cells.every((c) => c !== null)
        ? {
            gamma: exposureNodes(
              prices,
              cells.map((c) => c.gexUsdPerPct),
            ),
            charm: exposureNodes(
              prices,
              cells.map((c) => c.charmBtcPerHour!),
            ),
          }
        : null;
    const underResolved = active.some(
      (l) =>
        l.btc !== 0 &&
        moves.some(
          (m, i) =>
            i > 0 &&
            moves[i - 1]! < l.strike / l.forward - 1 &&
            m >= l.strike / l.forward - 1 &&
            m - moves[i - 1]! > l.iv * Math.sqrt((l.expiry - time) / YEAR),
        ),
    );
    return {
      time,
      cells,
      nodes,
      underResolved,
      activeContracts: active.length,
      fallbackContracts: model === 'flow' ? active.filter((l) => l.oi > 0 && l.fallback).length : 0,
    };
  };
  return {
    times,
    column,
    data: {
      model,
      observedAt: frame.observedAt,
      referenceSpot,
      prices,
      moves,
      skipped,
      positions:
        model === 'flow' && !legs.some((l) => l.matched && l.oi > 0)
          ? []
          : Array.from(positions, ([strike, btc]) => ({ strike, btc })).sort(
              (a, b) => a.strike - b.strike,
            ),
    },
  };
}

export function computeExposureSurface(frame: ExposureFrame, options: SurfaceOptions = {}) {
  const { times, column, data } = prepareSurface(frame, options);
  return { ...data, columns: times.map(column) };
}

export async function computeLiveExposure(frame: ExposureFrame, model: ExposureModel) {
  const { times, column, data } = prepareSurface(frame, { model });
  const columns = [];
  for (const time of times) {
    columns.push(column(time));
    if (columns.length % 4 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return { ...data, columns };
}
