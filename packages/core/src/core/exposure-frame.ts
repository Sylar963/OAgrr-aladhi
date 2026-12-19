import { ExposureFrameSchema } from '@oggregator/protocol';
import type { BookLookup } from './dealer-book.js';
import type { VenueOptionChain } from './types.js';

function positive(value: number | null) {
  return value !== null && Number.isFinite(value) && value > 0 ? value : null;
}

export function captureExposure(chain: VenueOptionChain, lookup: BookLookup, observedAt: number) {
  const contracts = Object.values(chain.contracts)
    .map((c) => {
      const position = lookup(c.venue, c.symbol);
      const q = c.quote;
      return {
        venue: c.venue,
        symbol: c.symbol,
        exchangeSymbol: c.exchangeSymbol,
        strike: c.strike,
        right: c.right,
        expiryTs: c.expiryTs ?? Date.parse(c.expiry + 'T08:00:00Z'),
        expiryEstimated: c.expiryTs == null,
        contractSize: positive(c.contractSize),
        quoteTs: Number.isSafeInteger(q.timestamp) ? positive(q.timestamp) : null,
        spot: positive(q.indexPriceUsd),
        forward: positive(q.underlyingPriceUsd),
        markIv: positive(c.greeks.markIv),
        oi: q.openInterest === 0 ? 0 : positive(q.openInterest),
        book: position ?? null,
      };
    })
    .filter((c) => c.expiryTs > observedAt);
  const frame = ExposureFrameSchema.parse({
    version: 2,
    venue: chain.venue,
    underlying: chain.underlying,
    observedAt,
    chainAsOf: chain.asOf,
    expiry: chain.expiry,
    contracts,
  });
  return { frame, audit: auditExposure(frame) };
}

export function auditExposure(frame: import('@oggregator/protocol').ExposureFrame) {
  const observedAt = frame.observedAt;
  const rows = frame.contracts;
  const audit = {
    coverage: frame.coverage,
    expiry: frame.expiry,
    contracts: frame.coverage?.reduce((n, c) => n + c.total, 0) ?? rows.length,
    missingOi: rows.filter((c) => c.oi === null).length,
    missingIv: rows.filter((c) => !c.markIv).length,
    unmatched: rows.filter((c) => !c.book).length,
    staleQuotes:
      frame.coverage?.reduce((n, c) => n + c.stale, 0) ??
      rows.filter((c) => !c.quoteTs || c.quoteTs > observedAt || observedAt - c.quoteTs > 60000)
        .length,
    staleBooks: rows.filter((c) => c.book && observedAt - c.book.lastSnapshotTs > 1800000).length,
    usableOiBtc: rows.reduce(
      (n, c) =>
        n +
        (c.quoteTs &&
        c.quoteTs <= observedAt &&
        observedAt - c.quoteTs <= 60000 &&
        c.markIv &&
        c.spot &&
        c.forward &&
        c.contractSize &&
        c.oi
          ? c.contractSize * c.oi
          : 0),
      0,
    ),
  };
  return audit;
}

type Frame = import('@oggregator/protocol').ExposureFrame;
type Venue = VenueOptionChain['venue'];

function median(values: number[]) {
  const sorted = values.sort((a, b) => a - b);
  return sorted.length
    ? (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2
    : null;
}

export function aggregateExposure(
  inputs: { venue: Venue; frame?: Frame; unlisted?: boolean }[],
  expiry: string,
  observedAt: number,
) {
  const coverage: NonNullable<Frame['coverage']> = [];
  const contracts: Frame['contracts'] = [];
  const settlement = Date.parse(expiry + 'T08:00:00Z');
  const indices: number[] = [];
  for (const { venue, frame, unlisted } of inputs) {
    const info: NonNullable<Frame['coverage']>[number] = {
      venue,
      total: frame?.contracts.length ?? 0,
      stale: 0,
      usable: 0,
      oiBtc: 0,
      lastQuote: null,
      status: unlisted ? 'unlisted' : 'unavailable',
    };
    coverage.push(info);
    if (!frame || frame.venue !== venue || frame.expiry !== expiry || frame.chainAsOf > observedAt)
      continue;
    const matching = frame.contracts.filter(
      (c) => c.expiryTs === settlement && c.expiryTs > observedAt,
    );
    if (!matching.length) {
      info.status = 'settlement';
      continue;
    }
    const fresh = matching.filter(
      (c) => c.quoteTs && c.quoteTs <= observedAt && observedAt - c.quoteTs <= 60000,
    );
    info.stale = matching.length - fresh.length;
    if (!fresh.length) {
      info.status = 'stale';
      continue;
    }
    info.lastQuote = Math.max(...fresh.map((c) => c.quoteTs!));
    const rows = fresh.filter(
      (c) => c.oi != null && c.markIv && c.contractSize && (c.spot || c.forward),
    );
    if (!rows.length) {
      info.status = 'incomplete';
      continue;
    }
    const index = median(rows.flatMap((c) => (c.spot ? [c.spot] : [])));
    if (index) indices.push(index);
    info.status = 'included';
    info.usable = rows.length;
    info.oiBtc = rows.reduce((n, c) => n + c.oi! * c.contractSize!, 0);
    contracts.push(...rows.map((c) => ({ ...c, venue })));
  }
  const spot = median(indices) ?? median(contracts.map((c) => c.forward!));
  if (!spot || !contracts.length) throw new Error('No current BTC exposure quotes');
  // All venues share a USD scenario axis. Preserve each contract's forward basis.
  const normalized = contracts.map((c) => ({
    ...c,
    spot,
    forward: (spot * (c.forward ?? c.spot!)) / (c.spot ?? spot),
  }));
  const frame: Frame = {
    version: 2,
    underlying: 'BTC',
    venue: inputs.length === 1 ? inputs[0]!.venue : 'all',
    coverage,
    expiry,
    observedAt,
    chainAsOf: Math.min(...coverage.filter((c) => c.usable).map((c) => c.lastQuote!)),
    contracts: normalized,
  };
  return frame;
}
