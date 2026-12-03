import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';

export interface EntryConnection {
  color: string;
  points: readonly { time: number; price: number }[];
}

type DrawTarget = Parameters<IPrimitivePaneRenderer['draw']>[0];

export class EntryConnectionsPrimitive implements ISeriesPrimitive<Time> {
  private connections: readonly EntryConnection[] = [];
  private attachment: SeriesAttachedParameter<Time> | null = null;
  private readonly view: IPrimitivePaneView = {
    zOrder: () => 'normal',
    renderer: () => ({ draw: (target: DrawTarget) => this.draw(target) }),
  };
  private readonly views = [this.view];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.attachment = param;
  }

  detached(): void {
    this.attachment = null;
  }

  setConnections(connections: readonly EntryConnection[]): void {
    this.connections = connections;
    this.attachment?.requestUpdate();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: DrawTarget): void {
    // biome-ignore lint/correctness/useHookAtTopLevel: lightweight-charts canvas API.
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      const attachment = this.attachment;
      if (attachment == null) return;
      ctx.save();
      ctx.lineWidth = 1.5;
      ctx.globalAlpha = 0.75;
      ctx.setLineDash([6, 4]);
      const timeScale = attachment.chart.timeScale();
      for (const connection of this.connections) {
        ctx.strokeStyle = connection.color;
        ctx.beginPath();
        let started = false;
        for (const point of connection.points) {
          const x = timeScale.timeToCoordinate(point.time as Time);
          const y = attachment.series.priceToCoordinate(point.price);
          if (x == null || y == null) {
            started = false;
            continue;
          }
          if (started) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
          started = true;
        }
        ctx.stroke();
      }
      ctx.restore();
    });
  }
}
