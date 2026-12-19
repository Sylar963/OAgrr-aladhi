import { getVenueContractMultiplier } from '../trade-persistence.js';
import type { ExposureFrame } from '@oggregator/protocol';
import type { TradeEvent } from '../runtime/trades/types.js';
import { cdf, d1 } from '../feeds/thalex/bs-solver.js';

function markKey(frame: ExposureFrame, c: ExposureFrame['contracts'][number]) {
  const venue = c.venue ?? frame.venue;
  return venue === 'deribit' ? c.exchangeSymbol : venue + ':' + c.exchangeSymbol;
}
export function exposureFlow(frame: ExposureFrame, trades: readonly TradeEvent[]) {
  const instruments = new Map(
    frame.contracts.map((c) => [(c.venue ?? frame.venue) + ':' + c.exchangeSymbol, c]),
  );
  const start = frame.observedAt - 3600000;
  const buckets = Array.from({ length: 12 }, (_, i) => ({
    time: start + i * 300000,
    btc: 0,
    count: 0,
  }));
  const seen = new Set<string>();
  let estimated = 0,
    latest: number | null = null,
    used = 0,
    excluded = 0;
  for (const trade of trades) {
    if (
      trade.underlying !== 'BTC' ||
      trade.timestamp <= start ||
      trade.timestamp > frame.observedAt
    )
      continue;
    const key = trade.venue + ':' + trade.instrument;
    const contract = instruments.get(key);
    if (!contract) continue;
    if (!trade.tradeId) {
      excluded++;
      continue;
    }
    const uid = key + ':' + trade.tradeId;
    if (seen.has(uid)) continue;
    seen.add(uid);
    const index = trade.indexPrice ?? contract.spot;
    const iv = trade.iv ?? contract.markIv;
    const years = (contract.expiryTs - trade.timestamp) / (365 * 86400000);
    if (
      trade.isBlock ||
      trade.exchangeEvidence?.comboId ||
      trade.exchangeEvidence?.comboTradeId ||
      !index ||
      index <= 0 ||
      !iv ||
      iv <= 0 ||
      years <= 0 ||
      !(trade.size > 0)
    ) {
      excluded++;
      continue;
    }

    const delta = cdf(d1(index, contract.strike, iv, years)) - (contract.right === 'put' ? 1 : 0);
    if (!Number.isFinite(delta)) {
      excluded++;
      continue;
    }
    const bucket = buckets[Math.ceil((trade.timestamp - start) / 300000) - 1]!;
    bucket.btc +=
      (trade.side === 'buy' ? 1 : -1) *
      trade.size *
      getVenueContractMultiplier(trade.venue, 'BTC') *
      delta;
    if (trade.indexPrice == null || trade.iv == null) estimated++;
    latest = Math.max(latest ?? 0, trade.timestamp);
    bucket.count++;
    used++;
  }
  return { used, excluded, buckets, estimated, latest };
}

export function exposureMarks(frame: ExposureFrame) {
  const ivs: Record<string, number> = {};
  for (const c of frame.contracts) {
    if (
      c.markIv &&
      c.markIv > 0 &&
      c.quoteTs &&
      c.quoteTs <= frame.observedAt &&
      frame.observedAt - c.quoteTs <= 60000 &&
      c.expiryTs > frame.observedAt
    )
      ivs[markKey(frame, c)] = c.markIv;
  }
  return { time: frame.observedAt, ivs };
}

export function exposurePanels(
  frame: ExposureFrame,
  spot: number | null,
  prior: ReturnType<typeof exposureMarks>[],
) {
  const current = exposureMarks(frame);
  const available = frame.contracts.filter((c) => current.ivs[markKey(frame, c)]);
  const closest =
    spot === null ? Infinity : Math.min(...available.map((c) => Math.abs(c.strike - spot)));
  const atm = available.filter((c) => spot !== null && Math.abs(c.strike - spot) === closest);
  const atmIv = atm.length
    ? atm.reduce((sum, c) => sum + current.ivs[markKey(frame, c)]!, 0) / atm.length
    : null;
  return {
    atmIv,
    marks: [
      ...prior.filter((p) => p.time < frame.observedAt && p.time >= frame.observedAt - 3600000),
      current,
    ],
    flow: frame.flow,
  };
}
