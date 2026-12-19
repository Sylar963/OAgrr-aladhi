import type { ExposureResponse } from '@oggregator/protocol';
import { nodeColor, type nodePaths } from './nodePaths';

type Paths = ReturnType<typeof nodePaths>;
type Metric = 'gamma' | 'charm';
type Kind = Paths[number]['kind'];

export function nodeName(metric: Metric, kind: Kind) {
  return (
    (metric === 'gamma' ? 'G' : 'C') + (kind === 'peaks' ? '+' : kind === 'troughs' ? '−' : '0')
  );
}

export function prominence(values: number[], index: number, peak: boolean) {
  const sign = peak ? 1 : -1;
  const top = sign * values[index]!;
  function drop(step: number) {
    let floor = top;
    for (let i = index + step; i >= 0 && i < values.length; i += step) {
      const value = sign * values[i]!;
      if (value > top) break;
      floor = Math.min(floor, value);
    }
    return top - floor;
  }
  return Math.min(drop(-1), drop(1));
}

export function describePaths(data: ExposureResponse, metric: Metric, paths: Paths) {
  const samples = new Map(
    data.columns.map((col) => {
      const values = col.cells.map(
        (c) => (metric === 'gamma' ? c?.gexUsdPerPct : c?.charmBtcPerHour) ?? 0,
      );
      return [col.time, { values, scale: Math.max(...values.map(Math.abs)) }] as const;
    }),
  );
  const step = data.prices[1]! - data.prices[0]!;
  return paths.map(({ kind, points }) => {
    const color = nodeColor(metric, kind);
    const name = nodeName(metric, kind);
    const details = points.map((point) => {
      const { values, scale } = samples.get(point.time)!;
      const i = Math.max(
        0,
        Math.min(values.length - 1, Math.round((point.price - data.prices[0]!) / step)),
      );
      const strength = scale ? prominence(values, i, kind === 'peaks') / scale : 0;
      return {
        ...point,
        kind,
        name,
        color,
        strength,
        value: kind === 'crossings' ? 0 : values[i]!,
      };
    });
    return { kind, points: details, strength: Math.max(...details.map((p) => p.strength)) };
  });
}

export type NodeDetail = ReturnType<typeof describePaths>[number]['points'][number];

export function labelPositions(
  points: (NodeDetail & { x: number; y: number })[],
  height: number,
  reserved: number[],
) {
  const occupied = [...reserved];
  return points
    .sort((a, b) => b.strength - a.strength)
    .flatMap((point) => {
      for (const offset of [0, -19, 19, -38, 38]) {
        const top = Math.max(10, Math.min(height - 10, point.y + offset));
        if (occupied.some((v) => Math.abs(v - top) < 19)) continue;
        occupied.push(top);
        return [{ ...point, top }];
      }
      return [];
    });
}
