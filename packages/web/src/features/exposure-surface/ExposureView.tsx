import { nodePaths } from './nodePaths';
import { useSpotBars } from '@hooks/useLiveSpotOverlay';
import { VENUE_IDS } from '@oggregator/protocol';
import ExposurePanels, { rangeAt } from './ExposurePanels';
import { Replay, type Selection } from './Replay';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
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
  locked: ExposureResponse | null;
};

function Plot({ data, metric, bars, low, high, index, row, inspect, nodes, locked }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { columns, prices, observedAt } = data;
  const gamma = metric === 'gamma';
  const paths = useMemo(() => (nodes ? nodePaths(data, metric) : []), [data, metric, nodes]);
  const max = Math.max(
    0,
    ...(locked ?? data).columns.flatMap((c) =>
      c.cells
        .slice(low, high + 1)
        .map((cell) => Math.abs((gamma ? cell?.gexUsdPerPct : cell?.charmBtcPerHour) ?? 0)),
    ),
  );
  const end = columns.at(-1)!.time;
  const x = (t: number) => 0.3 + (0.7 * (t - observedAt)) / Math.max(1, end - observedAt);
  const y = (p: number) => (prices[high]! - p) / (prices[high]! - prices[low]!);
  useEffect(() => {
    const canvas = ref.current!;
    function draw() {
      const w = canvas.clientWidth,
        h = canvas.clientHeight;
      if (!w || !h) return;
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
      ctx.rect(0.3 * w, 0, w * 0.7, h);
      ctx.clip();
      const dx = 0.7 * w * Math.min(1, 300000 / Math.max(1, end - observedAt));
      ctx.drawImage(raster, 0.3 * w - dx / 2, -dy / 2, dx * columns.length, h + dy);
      if (!columns.at(-1)?.cells.some(Boolean)) {
        const last = x(columns.at(-2)?.time ?? observedAt);
        ctx.clearRect((w * (last + 1)) / 2, 0, w, h);
      }
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      for (const { kind, points } of paths) {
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
        ctx.strokeStyle =
          kind === 'crossings'
            ? '#e5f1ffad'
            : kind === 'peaks'
              ? '#ffd16e'
              : gamma
                ? '#6dffbc'
                : '#73eaff';
        ctx.stroke();
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#e2edffaf';
      ctx.setLineDash([6, 5]);
      for (const side of [0, 1] as const) {
        ctx.beginPath();
        for (const c of columns) {
          const range = rangeAt(data, c.time);
          if (range) ctx.lineTo(x(c.time) * w, y(range[side]) * h);
        }
        ctx.stroke();
      }
      ctx.restore();
      const start = observedAt - 3600000;
      for (const past of data.replay?.history ?? []) {
        const left = (0.3 * w * (past.time - start)) / 3600000;
        const width = Math.min(w * 0.3 - left, (w * 0.3) / 12);
        for (let j = low; j <= high; j++) {
          const cell = past.cells[j];
          const v = gamma ? cell?.gexUsdPerPct : cell?.charmBtcPerHour;
          if (v == null || !max) continue;
          ctx.globalAlpha = Math.min(1, Math.sqrt(Math.abs(v) / max));
          ctx.fillStyle = gamma ? (v > 0 ? '#2adaaa' : '#f24457') : v > 0 ? '#ffb72a' : '#00c7ed';
          ctx.fillRect(left, (high - j - 0.5) * dy, width, dy);
        }
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#cfdeec25';
      for (let i = 1; i < 8; i++) ctx.fillRect(0, (i * h) / 8, w, 1);
      ctx.fillStyle = '#dae5ff88';
      ctx.fillRect(0.3 * w, 0, 1, h);
      const bw = (0.3 * w) / 60;
      for (const bar of bars) {
        if (bar.timestamp < start || (data.replay && bar.timestamp + 60000 > observedAt)) continue;
        const px = Math.min(0.3 * w - bw, ((bar.timestamp - start) / 60000) * bw);
        ctx.fillStyle = bar.close >= bar.open ? '#5eeaca' : '#ff7684';
        ctx.fillRect(px + bw / 2, y(bar.high) * h, 1, (y(bar.low) - y(bar.high)) * h);
        ctx.fillRect(
          px,
          y(Math.max(bar.open, bar.close)) * h,
          Math.max(1, bw - 0.6),
          Math.max(1, Math.abs(y(bar.open) - y(bar.close)) * h),
        );
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [data, metric, bars, low, high, paths, max]);
  return (
    <section className={s.plot} data-metric={metric}>
      <header>
        <strong>{gamma ? 'Gamma · $ / 1%' : 'Charm · BTC / h'}</strong>
        <span>±{fmt(max).replace('+', '')}</span>
        <i />
      </header>
      <div
        className={s.field}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const time =
            observedAt +
            clamp(((e.clientX - r.left) / r.width - 0.3) / 0.7, 1) * (end - observedAt);
          let nearest = 0;
          columns.forEach((c, i) => {
            if (Math.abs(c.time - time) < Math.abs(columns[nearest]!.time - time)) nearest = i;
          });
          inspect(
            nearest,
            low +
              clamp(Math.round((1 - (e.clientY - r.top) / r.height) * (high - low)), high - low),
          );
        }}
      >
        <canvas ref={ref} />
        {!bars.length && <small>Spot unavailable</small>}
        <div className={s.vertical} style={{ left: x(columns[index]!.time) * 100 + '%' }} />
        <div className={s.horizontal} style={{ top: ((high - row) / (high - low)) * 100 + '%' }} />
      </div>
      <footer>
        <span>−1h</span>
        <span>{clock(observedAt)}</span>
        <span>
          {end === data.expiryTs ? 'Expiry ' : ''}
          {clock(end)} UTC
        </span>
      </footer>
    </section>
  );
}

export default function ExposureView() {
  const [model, setModel] = useState('flow');
  const [replay, setReplay] = useState(false);
  const [venue, setVenue] = useState('all');
  const [stream, setStream] = useState<{ bar: Candles[number]; received: number }[]>([]);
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
  const [nodes, setNodes] = useState(true);

  const [selected, setSelected] = useState<Selection | null>(null);
  const [locked, setLocked] = useState<ExposureResponse | null>(null);
  const scope = replay ? selected?.expiry : expiry;
  const query = useQuery({
    queryKey: ['btc-exposure', model, scope, selected?.at, replay ? 'recorded' : venue],
    enabled: !replay || !!selected,
    gcTime: replay ? 15000 : 300000,
    refetchOnWindowFocus: !replay,
    placeholderData: (prev) =>
      locked && selected && prev?.replay && prev.observedAt < selected.at ? prev : undefined,
    queryFn: async () =>
      ExposureResponseSchema.parse(
        await fetchJson<unknown>(
          '/exposure-surface?model=' +
            model +
            '&expiry=' +
            scope +
            (selected ? '&at=' + selected.at : '&venues=' + venue),
        ),
      ),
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
  const newest = stream.at(-1);
  const liveSpot =
    !replay && newest && Date.now() - newest.received < 10000 ? newest.bar.close : null;
  const liveBars = [
    ...(history.data ?? []).filter((bar) => !stream.some((s) => s.bar.timestamp === bar.timestamp)),
    ...stream.map((s) => s.bar),
  ];
  const props = {
    data,
    locked,
    bars: replay ? (data.replay?.candles ?? []) : liveBars,
    low,
    high,
    index,
    row,
    inspect,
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
            Left · {replay ? 'recorded exposure and ' : ''}1m spot candles　|　Right · scenarios
            with fixed IV and positions.{' '}
            {nodes && !gross
              ? 'White curves mark zero crossings. Gold marks peaks. Green and cyan mark Gamma and Charm troughs. '
              : ''}
            {columns.some((c) => c.underResolved)
              ? 'Narrow peaks may be missed near expiry. Nodes hidden there. '
              : ''}
            {!gross ? 'Dealer positions and hedge demand are estimates.' : ''}
          </div>
        </>
      )}
      <ExposurePanels data={data} key={data.expiry} />
    </div>
  );
}
