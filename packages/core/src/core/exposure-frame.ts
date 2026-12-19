import { ExposureFrameSchema } from '@oggregator/protocol';
import type { BookLookup } from './dealer-book.js';
import type { VenueOptionChain } from './types.js';

export function captureExposure(chain: VenueOptionChain, lookup: BookLookup, observedAt: number) {
  const contracts = Object.values(chain.contracts)
    .map((c) => {
      const position = lookup(c.venue, c.symbol);
      const q = c.quote;
      return {
        symbol: c.symbol,
        exchangeSymbol: c.exchangeSymbol,
        strike: c.strike,
        right: c.right,
        expiryTs: c.expiryTs ?? Date.parse(c.expiry + 'T08:00:00Z'),
        expiryEstimated: c.expiryTs == null,
        contractSize: c.contractSize,
        quoteTs: q.timestamp,
        spot: q.indexPriceUsd,
        forward: q.underlyingPriceUsd,
        markIv: c.greeks.markIv,
        oi: q.openInterest,
        book: position ?? null,
      };
    })
    .filter((c) => c.expiryTs > observedAt);
  const frame = ExposureFrameSchema.parse({
    version: 1,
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
    expiry: frame.expiry,
    contracts: rows.length,
    missingOi: rows.filter((c) => c.oi === null).length,
    missingIv: rows.filter((c) => !c.markIv).length,
    unmatched: rows.filter((c) => !c.book).length,
    staleQuotes: rows.filter((c) => !c.quoteTs || observedAt - c.quoteTs > 60000).length,
    staleBooks: rows.filter((c) => c.book && observedAt - c.book.lastSnapshotTs > 1800000).length,
    usableOiBtc: rows.reduce(
      (n, c) =>
        n + (c.markIv && c.spot && c.forward && c.contractSize && c.oi ? c.contractSize * c.oi : 0),
      0,
    ),
  };
  return audit;
}
