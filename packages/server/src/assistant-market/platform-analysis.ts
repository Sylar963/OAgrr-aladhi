import { type FlowTrade } from '@oggregator/protocol';
import type { ExecutableQuoteSet } from './market-data-compaction.js';

export function venueComparison(
  chain: ExecutableQuoteSet,
  strike: number,
  right: 'call' | 'put',
  now: number,
) {
  const venues =
    chain.quotes.find((row) => row.strike === strike && row.right === right)?.venues ?? [];
  const quotes = venues.map((quote) => {
    const { askUsd, bidUsd, asOfMs } = quote;
    const ageMs = asOfMs === null ? null : now - asOfMs;
    const status =
      ageMs === null
        ? 'unknown_time'
        : ageMs < 0
          ? 'clock_skew'
          : ageMs > 30000
            ? 'stale'
            : askUsd === null || bidUsd === null || askUsd <= 0 || bidUsd <= 0
              ? 'one_sided'
              : bidUsd > askUsd
                ? 'crossed'
                : 'two_sided';
    return {
      ...quote,
      ageMs,
      status,
      spreadUsd:
        status === 'two_sided' && askUsd !== null && bidUsd !== null ? askUsd - bidUsd : null,
    };
  });
  return {
    source: '/api/chains',
    retrievedAt: now,
    underlying: chain.underlying,
    expiry: chain.expiry,
    strike,
    right,
    quotes,
    notes: [
      'Top of book only. Quotes older than the chain reader cutoff may be absent. Compare only two_sided rows with adequate size. Verify expiry time, settlement and venue terms separately. Missing fees are unknown.',
    ],
  };
}

export function summarizeFlow(trades: FlowTrade[], underlying: string, now: number) {
  const unique = new Map<string, FlowTrade>();
  for (const trade of trades) {
    if (trade.underlying !== underlying || trade.timestamp > now) continue;
    unique.set(JSON.stringify([trade.venue, trade.tradeUid]), trade);
  }
  const windows = [5, 15, 60].map((minutes) => {
    const rows = [...unique.values()].filter((trade) => trade.timestamp >= now - minutes * 60000);
    const known = rows.flatMap((row) => (row.notionalUsd === null ? [] : [row.notionalUsd]));
    return {
      minutes,
      prints: rows.length,
      buys: rows.filter((t) => t.side === 'buy').length,
      sells: rows.filter((t) => t.side === 'sell').length,
      blocks: rows.filter((t) => t.isBlock).length,
      missingNotional: rows.length - known.length,
      knownNotionalUsd: known.length ? known.reduce((a, b) => a + b, 0) : null,
    };
  });
  return {
    source: '/api/flow',
    underlying,
    retrievedAt: now,
    sampleSize: trades.length,
    uniquePrints: unique.size,
    windows,
    notes: [
      'Overlapping windows from up to 50 recent prints. Counts and USD sums cover this sample only. Side does not establish participant intent.',
    ],
  };
}
