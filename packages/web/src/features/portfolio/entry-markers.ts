import type { ExchangePortfolioTrade, PositionLeg, StrategyGroup } from '@oggregator/protocol';

import { strategyBias, type StrategyBias } from './strategy-label';

export interface StrategyEntry {
  id: string;
  connectionKey: string | null;
  group: StrategyGroup;
  bias: StrategyBias;
  // When the last leg was opened, i.e. when the structure was complete.
  openedAtMs: number;
  // Underlying at that leg's fill; null when the venue fill anchor is unavailable.
  spotUsd: number | null;
  // Spread between the first and last leg's open time; > 0 means it was legged in.
  leggedOverMs: number;
  fill?: { size: number; priceUsd: number };
}

function connectionKey(leg: PositionLeg): string {
  return JSON.stringify([
    leg.source,
    leg.venueHint,
    leg.underlying,
    leg.expiry,
    leg.strike,
    leg.optionRight,
    Math.sign(leg.size),
  ]);
}

function openingTrades(
  leg: PositionLeg,
  trades: readonly ExchangePortfolioTrade[],
): Array<{ trade: ExchangePortfolioTrade; size: number }> {
  const seen = new Set<string>();
  const matching = trades
    .filter((trade) => {
      if (
        trade.venue !== leg.source ||
        trade.underlying !== leg.underlying ||
        trade.expiry !== leg.expiry ||
        trade.strike !== leg.strike ||
        trade.optionRight !== leg.optionRight ||
        seen.has(trade.tradeId)
      )
        return false;
      seen.add(trade.tradeId);
      return true;
    })
    .sort((a, b) => b.timestampMs - a.timestampMs);
  const side = Math.sign(leg.size);
  let remaining = Math.abs(leg.size);
  const opening: Array<{ trade: ExchangePortfolioTrade; size: number }> = [];
  // Replay backwards to the most recent flat/flip boundary, so an earlier closed
  // position in the same contract cannot become part of this averaging sequence.
  for (const trade of matching) {
    const sameSide = (trade.direction === 'buy' ? 1 : -1) === side;
    if (sameSide) {
      opening.push({ trade, size: side * Math.min(remaining, trade.amount) });
      remaining -= trade.amount;
      if (remaining <= 1e-9) break;
    } else {
      remaining += trade.amount;
    }
  }
  return opening;
}

export function strategyEntries(
  groups: readonly StrategyGroup[],
  positions: readonly PositionLeg[],
  underlying: string,
  trades: readonly ExchangePortfolioTrade[] = [],
): StrategyEntry[] {
  const byId = new Map(positions.map((p) => [p.legId, p]));
  const entries: StrategyEntry[] = [];
  for (const group of groups) {
    if (group.underlying !== underlying) continue;
    const legs = group.legIds.map((id) => byId.get(id)).filter((l): l is PositionLeg => l != null);
    if (legs.length === 0 || legs.length !== group.legIds.length) continue;
    const single = group.kind === 'naked' && legs.length === 1 ? legs[0]! : null;
    if (single != null) {
      const fills = openingTrades(single, trades);
      if (fills.length > 0) {
        for (const { trade, size } of fills) {
          entries.push({
            id: `${group.groupId}:${trade.venue}:${trade.tradeId}`,
            connectionKey: connectionKey(single),
            group,
            bias: strategyBias(group),
            openedAtMs: trade.timestampMs,
            spotUsd: trade.underlyingPriceUsd ?? null,
            leggedOverMs: 0,
            fill: { size, priceUsd: trade.priceUsd },
          });
        }
        continue;
      }
    }
    if (
      legs.some(
        (leg) => leg.source !== 'manual' && leg.source !== 'paper' && leg.entryIvSource !== 'fill',
      )
    )
      continue;
    let last = legs[0]!;
    let firstTs = last.entryTs;
    for (const leg of legs) {
      if (leg.entryTs > last.entryTs) last = leg;
      firstTs = Math.min(firstTs, leg.entryTs);
    }
    entries.push({
      id: group.groupId,
      connectionKey: single == null ? null : connectionKey(single),
      group,
      bias: strategyBias(group),
      openedAtMs: last.entryTs,
      spotUsd: last.entryUnderlyingUsd ?? null,
      leggedOverMs: last.entryTs - firstTs,
    });
  }
  return entries.sort((a, b) => a.openedAtMs - b.openedAtMs);
}

export interface PlacedEntry {
  entry: StrategyEntry;
  time: number;
  price: number;
  approx: boolean;
}

export function entryConnections(placed: readonly PlacedEntry[]): PlacedEntry[][] {
  const sequences = new Map<string, PlacedEntry[]>();
  for (const point of placed) {
    const key = point.entry.connectionKey;
    if (key == null) continue;
    const sequence = sequences.get(key) ?? [];
    sequence.push(point);
    sequences.set(key, sequence);
  }
  return [...sequences.values()]
    .filter((sequence) => sequence.length > 1)
    .map((sequence) => sequence.sort((a, b) => a.entry.openedAtMs - b.entry.openedAtMs));
}

export function candleIndexAt(
  candleTimestampsMs: readonly number[],
  tsMs: number,
  candleDurationMs: number,
): number {
  let lo = 0;
  let hi = candleTimestampsMs.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (candleTimestampsMs[mid]! <= tsMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found >= 0 && tsMs < candleTimestampsMs[found]! + candleDurationMs ? found : -1;
}
