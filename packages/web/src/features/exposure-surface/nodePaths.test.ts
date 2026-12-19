import { expect, it } from 'vitest';
import { nodeColor, nodePaths } from './nodePaths';

const prices = [10, 20, 30, 40, 50];
function column(time: number, crossings: number[]) {
  const empty = { peaks: [], troughs: [], crossings: [] };
  return {
    time,
    underResolved: false,
    fallbackContracts: 0,
    activeContracts: 1,
    nodes: { gamma: { ...empty, crossings }, charm: empty },
    cells: [0, 3, 2, 0, 0].map((gexUsdPerPct) => ({
      gexUsdPerPct,
      charmBtcPerHour: null,
      hedgeUsdPerHour: null,
      flowShare: null,
    })),
  };
}

it('keeps new branches separate and matches each level once', () => {
  const columns = [column(1, [20, 40]), column(300001, [12, 21, 39])];
  expect(nodePaths({ prices, columns }, 'gamma').map((p) => p.points.map((q) => q.price))).toEqual([
    [20, 21],
    [40, 39],
  ]);
  expect(nodePaths({ prices, columns }, 'charm')).toEqual([]);
});

it('breaks lines across unresolved columns, long gaps, jumps and ambiguous matches', () => {
  const columns = [
    column(1, [20]),
    { ...column(2, [20]), underResolved: true },
    column(3, [20]),
    column(400000, [20]),
    column(400001, [40]),
    column(400002, [35, 45]),
  ];
  expect(nodePaths({ prices, columns }, 'gamma')).toEqual([]);
});

it('refines the peak between rows without moving the underlying samples', () => {
  const columns = [1, 2].map((time) => {
    const col = column(time, []);
    return { ...col, nodes: { ...col.nodes, gamma: { ...col.nodes.gamma, peaks: [20] } } };
  });
  expect(nodePaths({ prices, columns }, 'gamma')[0]?.points[0]?.price).toBe(22.5);
  expect(columns[0]?.nodes.gamma.peaks).toEqual([20]);
});

it('does not connect a falling zero crossing to a rising one', () => {
  const columns = [column(1, [25]), column(2, [25])];
  for (const [i, col] of columns.entries()) {
    col.cells[1]!.gexUsdPerPct = i ? -1 : 1;
    col.cells[2]!.gexUsdPerPct = i ? 1 : -1;
  }
  expect(nodePaths({ prices, columns }, 'gamma')).toEqual([]);
});

it('pairs green with Gamma peaks and yellow with Gamma troughs independently of Charm', () => {
  expect(nodeColor('gamma', 'peaks')).toBe('#6dffbc');
  expect(nodeColor('gamma', 'troughs')).toBe('#ffda4f');
  expect(nodeColor('charm', 'peaks')).toBe('#ffd16e');
  expect(nodeColor('charm', 'troughs')).toBe('#73eaff');
});

it('tracks refined crossings when a second crossing moves past the coarse sample', () => {
  function refined(time: number, crossings: number[], directions: (1 | -1)[], above: number) {
    const col = column(time, crossings);
    col.cells[1]!.gexUsdPerPct = above;
    return { ...col, nodes: { ...col.nodes, gamma: { ...col.nodes.gamma, directions } } };
  }
  const prices = [50000, 50250, 50500];
  const first = refined(1, [50125, 50225], [-1, 1], 1);
  const next = refined(2, [50125, 50275], [-1, 1], -1);
  expect(nodePaths({ prices, columns: [first, next] }, 'gamma')).toHaveLength(2);
  expect(nodePaths({ prices, columns: [first, refined(2, [50125], [1], 1)] }, 'gamma')).toEqual([]);
});
