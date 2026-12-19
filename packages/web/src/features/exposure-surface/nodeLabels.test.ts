import { expect, it } from 'vitest';
import { labelPositions, nodeName, prominence } from './nodeLabels';

it('measures a positive trough from the weaker shoulder and treats peaks symmetrically', () => {
  expect(prominence([9, 7, 4, 5, 6], 2, false)).toBe(2);
  expect(prominence([-9, -7, -4, -5, -6], 2, true)).toBe(2);
  expect(prominence([1, 1, 1], 1, true)).toBe(0);
  expect(nodeName('gamma', 'troughs')).toBe('G−');
  expect(nodeName('charm', 'peaks')).toBe('C+');
});

it('keeps endpoint badges clear of spot and range prices and each other', () => {
  const point = {
    time: 1,
    price: 48000,
    kind: 'peaks' as const,
    name: 'G+',
    color: 'green',
    strength: 0.1,
    value: 20,
    x: 500,
    y: 100,
  };
  const labels = labelPositions([point, { ...point, y: 101 }], 200, [100, 120]);
  expect(labels).toHaveLength(2);
  expect(Math.abs(labels[0]!.top - labels[1]!.top)).toBeGreaterThanOrEqual(19);
  for (const label of labels)
    for (const reserved of [100, 120])
      expect(Math.abs(label.top - reserved)).toBeGreaterThanOrEqual(19);
});
