import type { IPrimitivePaneRenderer, SeriesAttachedParameter, Time } from 'lightweight-charts';
import { describe, expect, it, vi } from 'vitest';

import { EntryConnectionsPrimitive } from './entry-connections-primitive';

describe('EntryConnectionsPrimitive', () => {
  it('draws dashed segments at current chart coordinates, including same-candle entries', () => {
    const primitive = new EntryConnectionsPrimitive();
    const requestUpdate = vi.fn();
    let scale = 2;
    primitive.attached({
      chart: { timeScale: () => ({ timeToCoordinate: (time: number) => time * scale }) },
      series: { priceToCoordinate: (price: number) => 100 - price },
      requestUpdate,
    } as unknown as SeriesAttachedParameter<Time>);
    primitive.setConnections([
      {
        color: '#60a5fa',
        points: [
          { time: 10, price: 80 },
          { time: 10, price: 70 },
          { time: 20, price: 60 },
        ],
      },
    ]);
    const context = {
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      strokeStyle: '',
      lineWidth: 0,
      globalAlpha: 1,
    };
    const target = {
      useMediaCoordinateSpace: (draw: (scope: { context: typeof context }) => void) =>
        draw({ context }),
    } as unknown as Parameters<IPrimitivePaneRenderer['draw']>[0];
    const draw = () => primitive.paneViews()[0]!.renderer()!.draw(target);
    draw();
    expect(requestUpdate).toHaveBeenCalledOnce();
    expect(context.setLineDash).toHaveBeenCalledWith([6, 4]);
    expect(context.strokeStyle).toBe('#60a5fa');
    expect(context.moveTo).toHaveBeenLastCalledWith(20, 20);
    expect(context.lineTo.mock.calls).toEqual([
      [20, 30],
      [40, 40],
    ]);
    scale = 3;
    draw();
    expect(context.moveTo).toHaveBeenLastCalledWith(30, 20);
    expect(context.lineTo).toHaveBeenLastCalledWith(60, 40);
    primitive.setConnections([]);
    context.stroke.mockClear();
    draw();
    expect(context.stroke).not.toHaveBeenCalled();
    primitive.detached();
    context.save.mockClear();
    draw();
    expect(context.save).not.toHaveBeenCalled();
  });
});
