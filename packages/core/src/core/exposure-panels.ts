import type { ExposureFrame } from '@oggregator/protocol';
import type { TradeEvent } from '../runtime/trades/types.js';
import { cdf, d1 } from '../feeds/thalex/bs-solver.js';

export function exposureFlow(frame: ExposureFrame, trades: readonly TradeEvent[]) {
  const instruments = new Map(frame.contracts.map((c) => [c.exchangeSymbol, c]));
  const start = frame.observedAt - 3600000;
  const buckets = Array.from({ length: 12 }, (_, i) => ({
    time: start + i * 300000,
    btc: 0,
    count: 0,
  }));
  const seen = new Set<string>();
  let used = 0,
    excluded = 0;
  for (const trade of trades) {
    if (
      trade.venue !== 'deribit' ||
      trade.underlying !== 'BTC' ||
      trade.timestamp <= start ||
      trade.timestamp > frame.observedAt
    )
      continue;
    const contract = instruments.get(trade.instrument);
    if (!contract) continue;
    if (trade.tradeId && seen.has(trade.tradeId)) continue;
    if (trade.tradeId) seen.add(trade.tradeId);
    const years = (contract.expiryTs - trade.timestamp) / (365 * 86400000);
    if (
      !trade.tradeId ||
      trade.isBlock ||
      trade.exchangeEvidence?.comboId ||
      trade.exchangeEvidence?.comboTradeId ||
      !trade.indexPrice ||
      !trade.iv ||
      trade.iv <= 0 ||
      years <= 0 ||
      !(trade.size > 0)
    ) {
      excluded++;
      continue;
    }
    // Deribit option amounts are already BTC. Use the trade index as a zero-basis forward proxy.
    const delta =
      cdf(d1(trade.indexPrice, contract.strike, trade.iv, years)) -
      (contract.right === 'put' ? 1 : 0);
    if (!Number.isFinite(delta)) {
      excluded++;
      continue;
    }
    const bucket = buckets[Math.ceil((trade.timestamp - start) / 300000) - 1]!;
    bucket.btc += (trade.side === 'buy' ? 1 : -1) * trade.size * delta;
    bucket.count++;
    used++;
  }
  return { used, excluded, buckets };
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
      ivs[c.exchangeSymbol] = c.markIv;
  }
  return { time: frame.observedAt, ivs };
}

export function exposurePanels(
  frame: ExposureFrame,
  spot: number | null,
  prior: ReturnType<typeof exposureMarks>[],
) {
  const current = exposureMarks(frame);
  const available = frame.contracts.filter((c) => current.ivs[c.exchangeSymbol]);
  const closest =
    spot === null ? Infinity : Math.min(...available.map((c) => Math.abs(c.strike - spot)));
  const atm = available.filter((c) => spot !== null && Math.abs(c.strike - spot) === closest);
  const atmIv = atm.length
    ? atm.reduce((sum, c) => sum + current.ivs[c.exchangeSymbol]!, 0) / atm.length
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
