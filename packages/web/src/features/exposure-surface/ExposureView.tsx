import { describePaths, labelPositions, type NodeDetail } from './nodeLabels';
import { useExposureCandles } from './useExposureCandles';
import { impliedRange, priceChannel, type StreamBar } from './displayData';
import { nodePaths, nodeColor } from './nodePaths';
import { useSpotBars } from '@hooks/useLiveSpotOverlay';
import { VENUE_IDS } from '@oggregator/protocol';
import ExposurePanels from './ExposurePanels';
import { Replay, type Selection } from './Replay';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchJson } from '@lib/http';
import { ExposureResponseSchema, type ExposureResponse } from '@oggregator/protocol';
import { z } from 'zod';
import s from './Exposure.module.css';

const candlesSchema = z.object({
  candles: z.array(
    z.object({
      timestamp: z.number(),
      open: z.number(),
      high: z.number(),
      low: z.number(),
      close: z.number(),
    }),
  ),
});
type Candles = z.infer<typeof candlesSchema>['candles'];
const clock = (t: number) => new Date(t).toISOString().slice(11, 16);
const number = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
});
const fmt = (n: number | null | undefined) => (n == null ? '—' : number.format(n));
const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
type Metric = 'gamma' | 'charm';
type Props = {
  data: ExposureResponse;
  metric: Metric;
  bars: Candles;
  low: number;
  high: number;
  index: number;
  row: number;
  inspect: (i: number, r: number) => void;
  nodes: boolean;
  threshold: number;
  showRange: boolean;
  showZeros: boolean;
  range: ReturnType<typeof impliedRange>;
  channel: ReturnType<typeof priceChannel>;
  spot: number | null;
  locked: ExposureResponse | null;
};

function Plot({
  data,
  metric,
  bars,
  low,
  high,
  index,
  row,
  inspect,
  nodes,
  threshold,
  locked,
  showRange,
  showZeros,
  range,
  channel,
  spot,
}: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { columns, prices, observedAt } = data;
  const gamma = metric === 'gamma';
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<NodeDetail | null>(null);
  const paths = useMemo(
    () =>
      nodes
        ? describePaths(data, metric, nodePaths(data, metric)).filter((p) =>
            p.kind === 'crossings' ? showZeros : p.strength >= threshold,
          )
        : [],
    [data, metric, nodes, threshold, showZeros],
  );
  useEffect(() => setHover(null), [paths, low, high]);
  const max = Math.max(
    0,
    ...(locked ?? data).columns.flatMap((c) =>
      c.cells
        .slice(low, high + 1)
        .map((cell) => Math.abs((gamma ? cell?.gexUsdPerPct : cell?.charmBtcPerHour) ?? 0)),
    ),
  );
  const end = columns.at(-1)!.time;
  const divider = Math.min(0.86, Math.max(0.3, 3600000 / (3600000 + end - observedAt)));
  const x = (t: number) =>
    divider + ((1 - divider) * (t - observedAt)) / Math.max(1, end - observedAt);
  const y = (p: number) => (prices[high]! - p) / (prices[high]! - prices[low]!);
  useEffect(() => {
    const canvas = ref.current!;
    function draw() {
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      if (!w || !h) return;
      setSize((old) => (old.w === w && old.h === h ? old : { w, h }));
      const dpr = window.devicePixelRatio || 1;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(dpr, dpr);
      const raster = document.createElement('canvas');
      raster.width = columns.length;
      raster.height = high - low + 1;
      const brush = raster.getContext('2d')!;
      columns.forEach((c, i) => {
        for (let j = low; j <= high; j++) {
          const cell = c.cells[j];
          const v = gamma ? cell?.gexUsdPerPct : cell?.charmBtcPerHour;
          if (v == null) continue;
          const rgb = gamma
            ? v > 0
              ? '42,218,170'
              : '242,68,87'
            : v > 0
              ? '255,183,42'
              : '0,199,237';
          brush.fillStyle = 'rgba(' + rgb + ',' + Math.sqrt(Math.abs(v) / (max || 1)) + ')';
          brush.fillRect(i, high - j, 1, 1);
        }
      });
      const dy = h / (high - low);
      ctx.save();
      ctx.beginPath();
      ctx.rect(divider * w, 0, w * (1 - divider), h);
      ctx.clip();
      const dx = (1 - divider) * w * Math.min(1, 300000 / Math.max(1, end - observedAt));
      ctx.drawImage(raster, divider * w - dx / 2, -dy / 2, dx * columns.length, h + dy);
      if (!columns.at(-1)?.cells.some(Boolean)) {
        const last = x(columns.at(-2)?.time ?? observedAt);
        ctx.clearRect((w * (last + 1)) / 2, 0, w, h);
      }
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (const { kind, points } of paths) {
        if (kind === 'crossings' && !showZeros) continue;
        const first = points[0]!;
        ctx.beginPath();
        ctx.moveTo(x(first.time) * w, y(first.price) * h);
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1]!,
            b = points[i]!;
          const delta = b.price - a.price;
          const before = a.price - (points[i - 2]?.price ?? a.price - delta);
          const after = (points[i + 1]?.price ?? b.price + delta) - b.price;
          const tangent = (d: number) => (d * delta > 0 ? (2 * d * delta) / (d + delta) : 0);
          const dt = (b.time - a.time) / 3;
          ctx.bezierCurveTo(
            x(a.time + dt) * w,
            y(a.price + tangent(before) / 3) * h,
            x(b.time - dt) * w,
            y(b.price - tangent(after) / 3) * h,
            x(b.time) * w,
            y(b.price) * h,
          );
        }
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = '#07121c88';
        ctx.stroke();
        ctx.lineWidth = kind === 'crossings' ? 0.9 : 1.35;
        ctx.strokeStyle = nodeColor(metric, kind);
        ctx.stroke();
      }
      ctx.restore();
      const start = observedAt - 3600000;
      raster.width = 1;
      const history = data.replay?.history ?? data.history ?? [];
      history.forEach((past, i) => {
        const left = Math.round((divider * w * (past.time - start)) / 3600000);
        const until = Math.min(history[i + 1]?.time ?? observedAt, past.time + 300000);
        const right = Math.round((divider * w * (until - start)) / 3600000);
        brush.clearRect(0, 0, 1, raster.height);
        for (let j = low; j <= high; j++) {
          const cell = past.cells[j];
          const v = gamma ? cell?.gexUsdPerPct : cell?.charmBtcPerHour;
          if (v == null || !max) continue;
          brush.globalAlpha = Math.min(1, Math.sqrt(Math.abs(v) / max));
          brush.fillStyle = gamma ? (v > 0 ? '#2adaaa' : '#f24457') : v > 0 ? '#ffb72a' : '#00c7ed';
          brush.fillRect(0, high - j, 1, 1);
        }
        ctx.drawImage(raster, left, -dy / 2, right - left, h + dy);
      });
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#cfdeec25';
      for (let i = 1; i < 8; i++) ctx.fillRect(0, (i * h) / 8, w, 1);
      ctx.fillStyle = '#dae5ff88';
      ctx.fillRect(divider * w, 0, 1, h);
      const bw = (divider * w) / 60;
      if (showRange) {
        ctx.save();
        ctx.shadowColor = '#051428';
        ctx.shadowBlur = 2;
        for (const side of [0, 1] as const) {
          ctx.strokeStyle = '#78bcff';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          let previous = -Infinity;
          for (const point of channel) {
            const px = (divider * w * (point.time - start)) / 3600000;
            const py = y(point.range[side]) * h;
            if (point.time - previous > 60000) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
            previous = point.time;
          }
          if (range && observedAt - previous <= 60000) ctx.lineTo(divider * w, y(range[side]) * h);
          ctx.stroke();
          if (!range) continue;
          const py = y(range[side]) * h;
          ctx.strokeStyle = '#78bcffb8';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(divider * w, py);
          ctx.lineTo(w, py);
          ctx.stroke();
          if (py < 7 || py > h - 7) continue;
          ctx.font = '11px monospace';
          const label = Math.round(range[side]).toLocaleString('en-US');
          const width = ctx.measureText(label).width + 8;
          ctx.fillStyle = '#8bcaff';
          ctx.fillRect(w - width, py - 7, width, 14);
          ctx.fillStyle = '#061629';
          ctx.fillText(label, w - width + 4, py + 4);
        }
        ctx.restore();
      }
      for (const bar of bars) {
        if (bar.timestamp < start || (data.replay && bar.timestamp + 60000 > observedAt)) continue;
        const px = Math.min(divider * w - bw, ((bar.timestamp - start) / 60000) * bw);
        ctx.fillStyle = bar.close >= bar.open ? '#5eeaca' : '#ff7684';
        ctx.fillRect(px + bw / 2, y(bar.high) * h, 1, (y(bar.low) - y(bar.high)) * h);
        ctx.fillRect(
          px,
          y(Math.max(bar.open, bar.close)) * h,
          Math.max(1, bw - 0.6),
          Math.max(1, Math.abs(y(bar.open) - y(bar.close)) * h),
        );
      }
      if (spot && y(spot) > 0 && y(spot) < 1) {
        const py = y(spot) * h;
        ctx.strokeStyle = '#b7eee0a6';
        ctx.setLineDash([2, 4]);
        ctx.beginPath();
        ctx.moveTo(0, py);
        ctx.lineTo(w, py);
        ctx.stroke();
        ctx.font = '11px monospace';
        const label = Math.round(spot).toLocaleString('en-US');
        const width = ctx.measureText(label).width + 8;
        ctx.fillStyle = '#137d70';
        ctx.fillRect(w - width, py - 7, width, 14);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, w - width + 4, py + 4);
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [
    data,
    metric,
    bars,
    low,
    high,
    paths,
    max,
    range,
    channel,
    showZeros,
    showRange,
    divider,
    spot,
  ]);
  const labels = size.h
    ? labelPositions(
        paths.flatMap((path) => {
          if (path.kind === 'crossings') return [];
          const point = [...path.points].reverse().find((p) => y(p.price) >= 0 && y(p.price) <= 1);
          if (!point) return [];
          const py = y(point.price) * size.h;
          return py < 0 || py > size.h ? [] : [{ ...point, x: x(point.time) * size.w, y: py }];
        }),
        size.h,
        [...(showRange && range ? range : []), ...(spot ? [spot] : [])].map(
          (price) => y(price) * size.h,
        ),
      )
    : [];
  const dollar = (p: number) => '$' + Math.round(p).toLocaleString('en-US');
  const title = (p: NodeDetail) =>
    (gamma ? 'Gamma ' : 'Charm ') +
    (p.kind === 'peaks' ? 'peak' : p.kind === 'troughs' ? 'trough' : 'zero crossing');
  return (
    <section className={s.plot} data-metric={metric}>
      <header>
        <strong>{gamma ? 'Gamma · $ / 1%' : 'Charm · BTC / h'}</strong>
        <span>±{fmt(max).replace('+', '')}</span>
        <i />
      </header>
      <div
        className={s.field}
        onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          if (e.target !== ref.current) return;
          const r = e.currentTarget.getBoundingClientRect();
          if (e.clientX - r.left < r.width * divider) {
            setHover(null);
            return;
          }
          const time =
            observedAt +
            clamp(((e.clientX - r.left) / r.width - divider) / (1 - divider), 1) *
              (end - observedAt);
          let nearest = 0;
          columns.forEach((c, i) => {
            if (Math.abs(c.time - time) < Math.abs(columns[nearest]!.time - time)) nearest = i;
          });
          let hit: NodeDetail | null = null;
          let distance = 10;
          for (const path of paths) {
            const point = path.points.find((p) => p.time === columns[nearest]!.time);
            if (!point) continue;
            const d = Math.abs(y(point.price) * r.height - (e.clientY - r.top));
            if (d < distance) {
              hit = point;
              distance = d;
            }
          }
          setHover(hit);
          inspect(
            nearest,
            low +
              clamp(Math.round((1 - (e.clientY - r.top) / r.height) * (high - low)), high - low),
          );
        }}
      >
        <canvas ref={ref} />
        {labels.map((p) => (
          <button
            type="button"
            className={s.nodeTag}
            key={p.name + p.price + '-' + p.time}
            style={{ left: Math.max(86, p.x), top: p.top, color: p.color }}
            aria-label={title(p) + ' ' + dollar(p.price) + ' at ' + clock(p.time) + ' UTC'}
            onFocus={() => setHover(p)}
            onBlur={() => setHover(null)}
            onPointerEnter={() => setHover(p)}
            onClick={() => setHover(p)}
          >
            {p.name} {dollar(p.price)}
          </button>
        ))}
        {hover && (
          <div
            role="tooltip"
            className={s.nodeTip}
            style={{
              color: hover.color,
              left: clamp(x(hover.time) * size.w - 100, Math.max(0, size.w - 210)),
              top:
                y(hover.price) * size.h > 95
                  ? y(hover.price) * size.h - 91
                  : y(hover.price) * size.h + 18,
            }}
          >
            {hover.name} · {title(hover)}
            <span>
              {dollar(hover.price)} ·{' '}
              {new Date(hover.time).toISOString().slice(5, 16).replace('T', ' ')} UTC
            </span>
            <span>
              ≈ {fmt(hover.value)} {gamma ? 'USD / 1%' : 'BTC / h'}
            </span>
          </div>
        )}
        {!bars.length && <small>Spot unavailable</small>}
        <div className={s.vertical} style={{ left: x(columns[index]!.time) * 100 + '%' }} />
        <div className={s.horizontal} style={{ top: ((high - row) / (high - low)) * 100 + '%' }} />
      </div>
      <footer>
        <span>−1h</span>
        <span style={{ left: divider * 100 + '%' }}>{clock(observedAt)}</span>
        <span>
          {end === data.expiryTs ? 'Expiry ' : ''}
          {clock(end)} UTC
        </span>
      </footer>
    </section>
  );
}

function surfaceQuery(model: string, scope: string, at: number | undefined, venue: string) {
  return {
    queryKey: ['btc-exposure', model, scope, at, at !== undefined ? 'recorded' : venue],
    staleTime: at !== undefined ? Infinity : 0,
    gcTime: at !== undefined ? 10000 : 300000,
    queryFn: async () =>
      ExposureResponseSchema.parse(
        await fetchJson<unknown>(
          '/exposure-surface?model=' +
            model +
            '&expiry=' +
            scope +
            (at !== undefined ? '&at=' + at : '&venues=' + venue),
        ),
      ),
  };
}

export default function ExposureView() {
  const [model, setModel] = useState('flow');
  const [replay, setReplay] = useState(false);
  const [venue, setVenue] = useState('all');
  const [stream, setStream] = useState<StreamBar[]>([]);
  useSpotBars(replay ? null : 'BTC', 60, true, (bar) =>
    setStream((prev) =>
      [
        ...prev.filter((c) => c.bar.timestamp !== bar.timestamp),
        { bar, received: Date.now() },
      ].slice(-3),
    ),
  );
  const [expiry, setExpiry] = useState('nearest');
  const [zoom, setZoom] = useState(10);
  const [center, setCenter] = useState(40);
  const [cursor, setCursor] = useState<readonly [number, number]>([0, 40]);
  const [metric, setMetric] = useState<Metric>('gamma');
  const [showRange, setShowRange] = useState(true);
  const [showZeros, setShowZeros] = useState(false);
  const [threshold, setThreshold] = useState(0.01);
  const [nodes, setNodes] = useState(true);

  const [selected, setSelected] = useState<Selection | null>(null);
  const [locked, setLocked] = useState<ExposureResponse | null>(null);
  const scope = replay ? selected?.expiry : expiry;
  const client = useQueryClient();
  const prefetch = useCallback(
    (point: Selection) => {
      void client.prefetchQuery(surfaceQuery(model, point.expiry, point.at, venue));
    },
    [client, model, venue],
  );
  const query = useQuery({
    ...surfaceQuery(model, scope ?? 'nearest', selected?.at, venue),
    enabled: !replay || !!selected,

    refetchOnWindowFocus: !replay,
    placeholderData: (prev) =>
      locked && selected && prev?.replay && prev.observedAt < selected.at ? prev : undefined,
    refetchInterval: replay ? false : 4000,
    retry: 1,
  });
  const history = useQuery({
    queryKey: ['btc-exposure-candles'],
    enabled: !replay,
    queryFn: async () =>
      candlesSchema.parse(
        await fetchJson<unknown>('/spot-candles?currency=BTC&resolution=60&buckets=65'),
      ).candles,
    refetchInterval: 30000,
  });
  const data = query.data;
  const { spot: liveSpot, bars } = useExposureCandles(
    replay,
    data?.replay?.candles,
    history.data,
    history.dataUpdatedAt,
    stream,
  );
  const spot = liveSpot ?? data?.referenceSpot ?? null;
  const range = useMemo(
    () => (data ? impliedRange(spot, data.atmIv, data.expiryTs - data.observedAt) : null),
    [data, spot],
  );
  const channel = useMemo(
    () => (data && showRange ? priceChannel(data, bars) : []),
    [data, showRange, bars],
  );
  useEffect(() => {
    if (query.isError) setLocked(null);
  }, [query.isError]);
  const togglePlayback = useCallback(
    (on: boolean) => setLocked(on ? (data ?? null) : null),
    [data],
  );
  const playback = replay ? (
    <Replay
      current={selected}
      prefetch={prefetch}
      select={setSelected}
      ready={!!data && !query.isPlaceholderData && !query.isFetching}
      playing={!!locked}
      toggle={togglePlayback}
    />
  ) : null;
  const controls = (
    <div className={s.controls}>
      <strong>
        BTC{' '}
        <span>
          / {replay ? (data?.coverage ? 'Recorded venues' : 'Deribit archive') : 'Exposure'}
        </span>
      </strong>
      {!replay && (
        <select
          aria-label="Venue"
          value={venue}
          onChange={(e) => {
            setVenue(e.target.value);
            setExpiry('nearest');
            setCursor([0, 40]);
          }}
        >
          <option value="all">All venues</option>
          {VENUE_IDS.map((v) => (
            <option key={v} value={v}>
              {v.toUpperCase()}
            </option>
          ))}
        </select>
      )}
      <button
        aria-pressed={replay}
        onClick={() => {
          setStream([]);
          setSelected(null);
          setLocked(null);
          setReplay(!replay);
          setCursor([0, 40]);
        }}
      >
        {replay ? 'Return to live' : 'Replay'}
      </button>
      {!replay && (
        <select
          aria-label="Expiry"
          value={expiry}
          onChange={(e) => {
            setExpiry(e.target.value);
            setCursor([0, 40]);
          }}
        >
          <option value="nearest">Nearest expiry</option>
          {(data?.expiries ?? (expiry === 'nearest' ? [] : [expiry])).map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      )}
      <select
        aria-label="Position model"
        value={model}
        onChange={(e) => {
          setLocked(null);
          setModel(e.target.value);
          setMetric('gamma');
        }}
      >
        <option value="flow">Flow-adjusted</option>
        <option value="conventional">Conventional</option>
        <option value="gross">Gross OI</option>
      </select>
      <button aria-pressed={nodes} onClick={() => setNodes(!nodes)}>
        Node lines
      </button>
      {nodes && model !== 'gross' && (
        <select
          aria-label="Minimum node prominence"
          title="Keep a curve when its peak or trough stands out by this fraction of the largest absolute exposure in a time slice."
          value={threshold}
          onChange={(e) => setThreshold(Number(e.target.value))}
        >
          <option value={0}>All nodes</option>
          <option value={0.01}>Min prominence 1%</option>
          <option value={0.05}>Min prominence 5%</option>
          <option value={0.1}>Min prominence 10%</option>
        </select>
      )}
      <button aria-pressed={showRange} onClick={() => setShowRange(!showRange)}>
        ±1σ channel
      </button>
      {nodes && model !== 'gross' && (
        <button aria-pressed={showZeros} onClick={() => setShowZeros(!showZeros)}>
          Zero lines
        </button>
      )}
      <button aria-label="Pan down" onClick={() => setCenter(Math.max(zoom, center - zoom / 2))}>
        ↓
      </button>
      <button aria-label="Pan up" onClick={() => setCenter(Math.min(80 - zoom, center + zoom / 2))}>
        ↑
      </button>
      <button
        aria-label="Zoom out"
        disabled={zoom === 40}
        onClick={() => {
          setZoom(zoom * 2);
          setCenter(40);
        }}
      >
        −
      </button>
      <button
        aria-label="Zoom in"
        disabled={zoom === 10}
        onClick={() => {
          setZoom(zoom / 2);
          setCenter(40);
        }}
      >
        +
      </button>
    </div>
  );
  if (!data)
    return (
      <div className={s.root}>
        {controls}
        {playback}
        {(!replay || selected) && (
          <p>
            {query.isError
              ? replay
                ? 'Recording unavailable. Select another frame.'
                : 'Feed or expiry unavailable. Try nearest expiry.'
              : 'Loading BTC exposure…'}
          </p>
        )}
      </div>
    );
  const { columns, prices } = data;
  const low = center - zoom,
    high = center + zoom;
  const index = clamp(cursor[0], columns.length - 1),
    row = Math.max(low, clamp(cursor[1], high));
  const col = columns[index]!,
    cell = col.cells[row];
  const inspect = (i: number, r: number) => setCursor([i, r]);
  const props = {
    data,
    locked,
    bars,
    range,
    showRange,
    showZeros,
    channel,
    spot,
    low,
    high,
    index,
    row,
    inspect,
    threshold,
    nodes,
  };
  const peak = Math.max(Number.EPSILON, ...data.positions.map((p) => Math.abs(p.btc)));
  const stale =
    query.isError ||
    data.staleQuotes === data.contracts ||
    Date.now() - data.chainAsOf > 60000 ||
    Date.now() >= data.expiryTs;
  const gross = model === 'gross';
  return (
    <div className={s.root} data-selected={metric} data-gross={gross}>
      {controls}
      {playback}
      <div className={s.info}>
        <b>
          {query.isPlaceholderData
            ? 'LOADING · PREVIOUS FRAME'
            : replay
              ? 'REPLAY'
              : stale
                ? 'STALE'
                : 'AS OF'}{' '}
          {new Date(data.observedAt).toISOString().slice(11, 19)} UTC
        </b>{' '}
        {liveSpot != null && <b>● Spot ${liveSpot.toFixed(2)} </b>}· Model $
        {data.referenceSpot?.toFixed(2)} · {data.estimated ? 'Estimated expiry' : 'Expiry'}{' '}
        {data.expiry} {clock(data.expiryTs)} UTC · {data.contracts - data.excluded}/{data.contracts}{' '}
        contracts · {data.staleQuotes} stale quotes · {data.staleBooks} stale books ·{' '}
        {col.fallbackContracts} fallback
      </div>
      {data.coverage && (
        <div className={s.venues}>
          {data.coverage.map((c) => (
            <span
              key={c.venue}
              data-active={c.status === 'included'}
              title={
                c.usable +
                '/' +
                c.total +
                ' contracts · ' +
                c.oiBtc.toFixed(2) +
                ' BTC OI · ' +
                (c.lastQuote ? new Date(c.lastQuote).toISOString() : 'No quote')
              }
            >
              {c.venue.toUpperCase()} <b>{c.status === 'included' ? c.usable : c.status}</b>
            </span>
          ))}
        </div>
      )}
      {!columns[0]!.cells.some(Boolean) || prices.length <= high ? (
        <p>Exposure unavailable for this model. Check quote coverage or select Gross OI.</p>
      ) : (
        <>
          {nodes && !gross && (
            <div className={s.nodeKey}>
              <span>
                <b style={{ color: nodeColor('gamma', 'peaks') }}>G+</b> Gamma peak
              </span>
              <span>
                <b style={{ color: nodeColor('gamma', 'troughs') }}>G−</b> Gamma trough
              </span>
              <span>
                <b style={{ color: nodeColor('charm', 'peaks') }}>C+</b> Charm peak
              </span>
              <span>
                <b style={{ color: nodeColor('charm', 'troughs') }}>C−</b> Charm trough
              </span>
              <span>+/− marks local highs and lows. Hover or tap a label for signed exposure.</span>
            </div>
          )}
          {!gross && (
            <div className={s.switcher}>
              {(['gamma', 'charm'] as const).map((m) => (
                <button key={m} aria-pressed={m === metric} onClick={() => setMetric(m)}>
                  {m}
                </button>
              ))}
            </div>
          )}
          <div
            className={s.board}
            tabIndex={0}
            role="group"
            aria-label="Exposure grid. Arrow keys move through price and projected time."
            onKeyDown={(e) => {
              if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
              e.preventDefault();
              inspect(
                clamp(
                  index + Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft'),
                  columns.length - 1,
                ),
                Math.max(
                  low,
                  clamp(row + Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown'), high),
                ),
              );
            }}
          >
            <Plot {...props} metric="gamma" />
            <section className={s.book}>
              <header>{gross ? 'OI' : 'Est. net'} · BTC</header>
              <div className={s.field}>
                {showRange && range && (
                  <div
                    className={s.band}
                    style={{
                      top:
                        ((prices[high]! - range[1]) / (prices[high]! - prices[low]!)) * 100 + '%',
                      height: ((range[1] - range[0]) / (prices[high]! - prices[low]!)) * 100 + '%',
                    }}
                  />
                )}
                {col.activeContracts > 0 &&
                  data.positions.map((p) => (
                    <i
                      key={p.strike}
                      title={p.strike + ' · ' + fmt(p.btc) + ' BTC'}
                      style={{
                        top:
                          (100 * (prices[high]! - p.strike)) / (prices[high]! - prices[low]!) + '%',
                        width: (Math.abs(p.btc) / peak) * 48 + '%',
                        ...(p.btc < 0 ? { right: '50%', background: '#ff8065' } : { left: '50%' }),
                      }}
                    />
                  ))}
                {Array.from({ length: 9 }, (_, i) => (
                  <span key={i} style={{ top: i * 12.5 + '%' }}>
                    {Math.round(prices[high]! - ((prices[high]! - prices[low]!) * i) / 8)}
                  </span>
                ))}
                <div
                  className={s.horizontal}
                  style={{ top: ((high - row) / (high - low)) * 100 + '%' }}
                />
              </div>
              <footer>USD strike</footer>
            </section>
            {!gross && <Plot {...props} metric="charm" />}
          </div>
          <div className={s.readout}>
            <b>
              {clock(col.time)} UTC · ${prices[row]!.toFixed(0)}
            </b>
            <span>Gamma {fmt(cell?.gexUsdPerPct)} USD/1%</span>
            {!gross && (
              <>
                <span>Charm {fmt(cell?.charmBtcPerHour)} BTC/h</span>
                <span>Hedge {fmt(cell?.hedgeUsdPerHour)} USD/h</span>
              </>
            )}
            {cell?.flowShare != null && <span>Flow {(cell.flowShare * 100).toFixed(0)}%</span>}
          </div>
          <div className={s.info}>
            Left ·{' '}
            {data.replay?.history.length || data.history?.length ? 'recorded exposure and ' : ''}1m
            spot candles　|　Right · scenarios with fixed IV and positions.{' '}
            {nodes && !gross
              ? 'Gamma peaks are green and troughs yellow. Charm peaks are gold and troughs cyan. '
              : ''}
            {showRange && 'Blue lines follow ±1σ to expiry using recorded IV. '}
            {showZeros && nodes && !gross && 'White lines mark zero crossings. '}
            {columns.some((c) => c.underResolved)
              ? 'Narrow peaks may be missed near expiry. Nodes hidden there. '
              : ''}
            {!gross ? 'Dealer positions and hedge demand are estimates.' : ''}
          </div>
        </>
      )}
      <ExposurePanels data={data} range={range} key={data.expiry} />
    </div>
  );
}
