import type { ExposureResponse } from '@oggregator/protocol';

type Point = { time: number; price: number };
type Kind = 'peaks' | 'troughs' | 'crossings';
type Path = { kind: Kind; points: Point[] };

function nearest(prices: number[], target: number, limit: number) {
  let index = -1;
  for (const [i, price] of prices.entries()) {
    const distance = Math.abs(price - target);
    if (distance < limit) {
      index = i;
      limit = distance;
    } else if (distance === limit) index = -1;
  }
  return index;
}

export function nodePaths(
  { prices, columns }: Pick<ExposureResponse, 'prices' | 'columns'>,
  metric: 'gamma' | 'charm',
) {
  const paths: Path[] = [];
  if (prices.length < 3) return paths;
  const step = prices[1]! - prices[0]!;
  for (const kind of ['crossings', 'peaks', 'troughs'] as const) {
    let previous: number[] = [];
    let active: Path[] = [];
    for (const col of columns) {
      const levels = col.underResolved ? [] : (col.nodes?.[metric][kind] ?? []);
      const current = levels.map((price) => {
        if (kind === 'crossings') return price;
        const i = prices.indexOf(price);
        const value = (j: number) =>
          metric === 'gamma' ? col.cells[j]?.gexUsdPerPct : col.cells[j]?.charmBtcPerHour;
        const a = value(i - 1),
          b = value(i),
          c = value(i + 1);
        if (a == null || b == null || c == null) return price;
        // Locate the vertex between price rows to avoid stair steps as a peak moves.
        const offset = (a - c) / (2 * (a - 2 * b + c));
        return Math.abs(offset) <= 0.5 ? price + offset * step : price;
      });
      active = current.map((price, i) => {
        const j = nearest(previous, price, 1.5 * step);
        const path = active[j];
        const last = path?.points.at(-1);
        const point = { time: col.time, price };
        if (
          path &&
          last &&
          col.time - last.time <= 300000 &&
          nearest(current, last.price, 1.5 * step) === i
        ) {
          path.points.push(point);
          return path;
        }
        const next = { kind, points: [point] };
        paths.push(next);
        return next;
      });
      previous = current;
    }
  }
  return paths.filter((path) => path.points.length > 1);
}
