import type { PaperTradeFollowDto } from '@oggregator/protocol';

export type Domain = readonly [number, number];
type Point = PaperTradeFollowDto['points'][number];

const HOUR_MS = 3_600_000;
const TIME_TICK_STEPS_H = [1, 2, 3, 6, 12, 24, 48, 72, 168];

export function timeDomain(follow: PaperTradeFollowDto): Domain {
  const first = follow.points[0]?.ts ?? follow.openedAt;
  const last = follow.points.at(-1)?.ts ?? first;
  const end = follow.status === 'open' && follow.expiryAt != null ? Math.max(last, follow.expiryAt) : last;
  return [first, end > first ? end : first + HOUR_MS];
}

function padded(min: number, max: number, fraction: number): Domain {
  const span = max - min || Math.abs(max) || 1;
  return [min - span * fraction, max + span * fraction];
}

export function priceDomain(follow: PaperTradeFollowDto): Domain {
  const values = follow.points.map((p) => p.underlyingUsd).filter((v): v is number => v != null);
  values.push(...follow.legs.map((leg) => leg.strike));
  if (follow.settlement) values.push(follow.settlement.priceUsd);
  if (values.length === 0) return [0, 1];
  return padded(Math.min(...values), Math.max(...values), 0.08);
}

export function pnlValue(point: Point): number | null {
  return point.pnlMarkUsd ?? point.pnlCloseUsd;
}

export function pnlDomain(follow: PaperTradeFollowDto): Domain {
  const values: number[] = [0];
  for (const point of follow.points) {
    if (point.pnlMarkUsd != null) values.push(point.pnlMarkUsd);
    if (point.pnlCloseUsd != null) values.push(point.pnlCloseUsd);
  }
  if (follow.entryPremiumUsd > 0) values.push(follow.entryPremiumUsd);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || Math.abs(hi) || 1;
  // Extra room below the low leaves space for the worst-point label under the line.
  return [lo - span * 0.32, hi + span * 0.1];
}

export function scale(domain: Domain, range: Domain): (value: number) => number {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const k = d1 === d0 ? 0 : (r1 - r0) / (d1 - d0);
  return (value) => r0 + (value - d0) * k;
}

/** Round-number ticks (1, 2, 2.5, 5 × 10ⁿ) covering the domain, about `count` of them. */
export function niceTicks(domain: Domain, count: number): number[] {
  const [lo, hi] = domain;
  const raw = (hi - lo) / Math.max(1, count);
  if (!(raw > 0)) return [lo];
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const span = hi - lo;
  const step = [1, 2, 2.5, 5, 10]
    .map((m) => m * magnitude)
    .reduce((best, candidate) =>
      Math.abs(span / candidate - count) < Math.abs(span / best - count) ? candidate : best,
    );
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

/** UTC-aligned time ticks at whole-hour steps so labels read 12:00, 18:00, 00:00. */
export function timeTicks(domain: Domain, count: number): number[] {
  const spanH = (domain[1] - domain[0]) / HOUR_MS;
  const stepH = TIME_TICK_STEPS_H.find((s) => spanH / s <= count) ?? 336;
  const step = stepH * HOUR_MS;
  const ticks: number[] = [];
  for (let t = Math.ceil(domain[0] / step) * step; t <= domain[1]; t += step) ticks.push(t);
  return ticks;
}

/** SVG path through defined values; a null breaks the line instead of drawing through a gap. */
export function linePath(
  points: Array<{ x: number; y: number | null }>,
): string {
  let path = '';
  let pen = false;
  for (const point of points) {
    if (point.y == null) {
      pen = false;
      continue;
    }
    path += `${pen ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
    pen = true;
  }
  return path;
}

/** Where settlement landed relative to the strikes, e.g. "$40 below the put". */
export function settlementRelation(follow: PaperTradeFollowDto): string | null {
  const settlement = follow.settlement;
  if (!settlement || follow.legs.length === 0) return null;
  const price = settlement.priceUsd;
  const nearest = [...follow.legs].sort(
    (a, b) => Math.abs(a.strike - price) - Math.abs(b.strike - price),
  )[0]!;
  const distance = Math.abs(price - nearest.strike);
  if (distance < 0.005) return `at the ${nearest.optionRight}`;
  const strikes = follow.legs.map((leg) => leg.strike);
  if (price > Math.min(...strikes) && price < Math.max(...strikes)) return 'between the strikes';
  const amount = distance >= 100 ? Math.round(distance).toLocaleString('en-US') : distance.toFixed(0);
  return `$${amount} ${price < nearest.strike ? 'below' : 'above'} the ${nearest.optionRight}`;
}

export function fmtSignedUsd(value: number): string {
  const rounded = Math.round(value);
  if (rounded === 0) return '$0';
  return `${rounded < 0 ? '−' : ''}$${Math.abs(rounded).toLocaleString('en-US')}`;
}

export function fmtPrice(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function fmtTimeTick(ts: number): string {
  const d = new Date(ts);
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const hh = String(d.getUTCHours()).padStart(2, '0');
  return `${day} ${hh}:00`;
}
