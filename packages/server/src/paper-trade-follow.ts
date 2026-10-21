import type { PersistedPaperTradeMark } from '@oggregator/db';
import {
  PAPER_TRADE_FOLLOW_SAMPLE_MS,
  type PaperFillDto,
  type PaperTradeDetailDto,
  type PaperTradeFollowDto,
} from '@oggregator/protocol';

export interface FollowSettlementPrice {
  priceUsd: number;
  source: string;
}

type Point = PaperTradeFollowDto['points'][number];

const ENTRY_INTENTS = new Set(['open', 'add']);

export function settlementInstant(expiry: string): number {
  return Date.parse(`${expiry}T08:00:00.000Z`);
}

function contractKey(leg: { expiry: string; strike: number; optionRight: string }): string {
  return `${leg.expiry}|${leg.strike}|${leg.optionRight}`;
}

function signedPremium(fill: PaperFillDto): number {
  return (fill.side === 'sell' ? 1 : -1) * fill.priceUsd * fill.quantity;
}

function signedQuantity(fill: PaperFillDto): number {
  return fill.side === 'buy' ? fill.quantity : -fill.quantity;
}

/**
 * Builds the "followed to settlement" series for one paper trade: each 10-minute sample is
 * the cash the trade has taken in so far (premium net of fees, from its own fills) plus the
 * open legs valued at marks, or closed at the touch with taker fees.
 */
export function buildPaperTradeFollow(
  detail: PaperTradeDetailDto,
  marks: PersistedPaperTradeMark[],
  settlementPrice: FollowSettlementPrice | null,
): PaperTradeFollowDto {
  const fills = [...detail.fills].sort(
    (a, b) => Date.parse(a.filledAt) - Date.parse(b.filledAt) || a.legIndex - b.legIndex,
  );
  const intentByOrder = new Map(detail.orders.map((link) => [link.order.id, link.intent]));
  const entryFills = fills.filter((fill) => ENTRY_INTENTS.has(intentByOrder.get(fill.orderId) ?? ''));
  const settlementFills = fills.filter((fill) => intentByOrder.get(fill.orderId) === 'settlement');

  const legsByKey = new Map<string, PaperTradeFollowDto['legs'][number]>();
  for (const fill of entryFills) {
    const key = contractKey(fill);
    const leg = legsByKey.get(key) ?? {
      expiry: fill.expiry,
      strike: fill.strike,
      optionRight: fill.optionRight,
      entryQuantity: 0,
    };
    leg.entryQuantity += signedQuantity(fill);
    legsByKey.set(key, leg);
  }
  const legs = [...legsByKey.values()].sort(
    (a, b) => a.expiry.localeCompare(b.expiry) || a.strike - b.strike || a.optionRight.localeCompare(b.optionRight),
  );
  const expiryAt = legs.length > 0 ? Math.max(...legs.map((leg) => settlementInstant(leg.expiry))) : null;

  const cashAt = (ts: number): number => {
    let cash = 0;
    for (const fill of fills) {
      if (Date.parse(fill.filledAt) > ts) break;
      cash += signedPremium(fill) - fill.feesUsd;
    }
    return cash;
  };

  const points: Point[] = [];
  const entryAt = entryFills.length > 0 ? Date.parse(entryFills.at(-1)!.filledAt) : Date.parse(detail.openedAt);
  if (entryFills.length > 0) points.push(entryPoint(entryFills, cashAt(entryAt), entryAt));

  for (const mark of marks) {
    const ts = mark.ts.getTime();
    if (ts <= entryAt) continue;
    if (expiryAt != null && ts > expiryAt) continue;
    const cash = cashAt(ts);
    let markValue: number | null = 0;
    let closeValue: number | null = 0;
    for (const leg of mark.legs) {
      const q = leg.netQuantity;
      if (q === 0) continue;
      markValue = markValue == null || leg.markUsd == null ? null : markValue + q * leg.markUsd;
      const touch = q > 0 ? leg.bidUsd : leg.askUsd;
      const fee = leg.closeFeeUsd ?? 0;
      closeValue =
        closeValue == null || touch == null ? null : closeValue + q * (q > 0 ? touch - fee : touch + fee);
    }
    points.push({
      ts,
      underlyingUsd: mark.underlyingPriceUsd,
      pnlMarkUsd: markValue == null ? null : cash + markValue,
      pnlCloseUsd: closeValue == null ? null : cash + closeValue,
    });
  }

  const finalCash = cashAt(Number.POSITIVE_INFINITY);
  const entryPremiumUsd = entryFills.reduce((sum, fill) => sum + signedPremium(fill), 0);
  let settlement: PaperTradeFollowDto['settlement'] = null;
  if (detail.status === 'closed' && settlementFills.length > 0 && expiryAt != null) {
    const priceUsd = settlementPrice?.priceUsd ?? settlementFills[0]!.underlyingSpotUsd;
    if (priceUsd != null) {
      settlement = {
        ts: expiryAt,
        priceUsd,
        source: settlementPrice?.source ?? 'settlement_fill',
        pnlUsd: finalCash,
        keptFraction: entryPremiumUsd > 0 ? finalCash / entryPremiumUsd : null,
      };
      points.push({ ts: expiryAt, underlyingUsd: priceUsd, pnlMarkUsd: finalCash, pnlCloseUsd: finalCash });
    }
  } else if (detail.status === 'closed' && detail.closedAt != null) {
    const closedAt = Date.parse(detail.closedAt);
    const lastFill = fills.at(-1);
    points.push({
      ts: closedAt,
      underlyingUsd: lastFill?.underlyingSpotUsd ?? null,
      pnlMarkUsd: finalCash,
      pnlCloseUsd: finalCash,
    });
  }

  let worst: PaperTradeFollowDto['worst'] = null;
  for (const point of points) {
    const pnl = point.pnlMarkUsd ?? point.pnlCloseUsd;
    if (pnl == null) continue;
    if (worst == null || pnl < worst.pnlUsd) worst = { ts: point.ts, pnlUsd: pnl, underlyingUsd: point.underlyingUsd };
  }

  return {
    tradeId: detail.id,
    underlying: detail.underlying,
    label: detail.label,
    strategyName: detail.strategyName,
    status: detail.status,
    openedAt: Date.parse(detail.openedAt),
    expiryAt,
    sampleIntervalMs: PAPER_TRADE_FOLLOW_SAMPLE_MS,
    legs,
    entryPremiumUsd,
    entryFeesUsd: entryFills.reduce((sum, fill) => sum + fill.feesUsd, 0),
    points,
    worst,
    settlement,
  };
}

// The fill recorded its own mark and touch, so the series starts at the spread actually paid
// rather than at a later sample.
function entryPoint(entryFills: PaperFillDto[], cash: number, ts: number): Point {
  let markValue: number | null = 0;
  let closeValue: number | null = 0;
  for (const fill of entryFills) {
    const q = signedQuantity(fill);
    markValue = markValue == null || fill.benchmarkMidUsd == null ? null : markValue + q * fill.benchmarkMidUsd;
    const touch = q > 0 ? fill.benchmarkBidUsd : fill.benchmarkAskUsd;
    closeValue = closeValue == null || touch == null ? null : closeValue + q * touch;
  }
  return {
    ts,
    underlyingUsd: entryFills.at(-1)?.underlyingSpotUsd ?? null,
    pnlMarkUsd: markValue == null ? null : cash + markValue,
    pnlCloseUsd: closeValue == null ? null : cash + closeValue,
  };
}
