import { useState } from 'react';
import type { ExposureResponse } from '@oggregator/protocol';
import s from './Exposure.module.css';

export function rangeAt(data: ExposureResponse, time: number) {
  if (!data.referenceSpot || !data.atmIv || time < data.observedAt) return null;
  const width = data.referenceSpot * data.atmIv * Math.sqrt((time - data.observedAt) / 31536000000);
  return [data.referenceSpot - width, data.referenceSpot + width] as const;
}

const pct = (v: number | undefined) => (v == null ? '—' : (100 * v).toFixed(2) + '%');
const signed = (n: number) => (n > 0 ? '+' : '') + n.toFixed(3);
const utc = (n: number) => new Date(n).toISOString().slice(11, 16);
export default function ExposurePanels({ data }: { data: ExposureResponse }) {
  const { marks, flow } = data;
  const [chosen, setChosen] = useState(['', '']);
  const symbols = [...new Set(marks.flatMap((m) => Object.keys(m.ivs)))].sort();
  const distance = (symbol: string) =>
    Math.abs(Number(symbol.split('-').at(-2)) - (data.referenceSpot ?? 0));
  const defaults = ['C', 'P'].map(
    (right) =>
      symbols.filter((k) => k.endsWith('-' + right)).sort((a, b) => distance(a) - distance(b))[0],
  );
  const pair = chosen.map((v, i) => (symbols.includes(v) ? v : (defaults[i] ?? symbols[i] ?? '')));
  const values = marks.flatMap((m) =>
    pair.map((k) => m.ivs[k]).filter((v): v is number => v != null),
  );
  const min = Math.min(...values),
    max = Math.max(...values);
  const point = (time: number, iv: number) => ({
    x: 4 + 392 * (1 + (time - data.observedAt) / 3600000),
    y: 64 - (56 * (iv - min)) / Math.max(max - min, 0.0001),
  });
  const peak = Math.max(0.001, ...(flow?.buckets.map((b) => Math.abs(b.btc)) ?? []));
  const end = data.columns.at(-1)!.time;
  const range = rangeAt(data, end);
  return (
    <div className={s.support}>
      <section>
        <strong>Contract IV · 1h</strong>
        <div className={s.pickers}>
          {pair.map((k, i) => (
            <label key={i} style={{ color: i ? '#ffbd64' : '#61d6f7' }}>
              <select
                aria-label={'IV contract ' + (i + 1)}
                value={k}
                onChange={(e) => setChosen(pair.map((v, j) => (i === j ? e.target.value : v)))}
              >
                {symbols.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>{' '}
              {pct(marks.at(-1)?.ivs[k])}
            </label>
          ))}
        </div>
        {marks.length < 2 || !values.length ? (
          <p>Waiting for another mark snapshot</p>
        ) : (
          <svg viewBox="0 0 400 72" preserveAspectRatio="none" aria-label="Recorded contract IV">
            {pair.map((k, i) => (
              <g key={i} stroke={i ? '#ffbd64' : '#61d6f7'}>
                {marks.map((m, j) => {
                  const iv = m.ivs[k];
                  if (iv == null) return null;
                  const p = point(m.time, iv),
                    prev = marks[j - 1],
                    prior = prev?.ivs[k];
                  const from =
                    prev && prior != null && m.time - prev.time <= 450000
                      ? point(prev.time, prior)
                      : null;
                  return (
                    <g key={m.time}>
                      {from && <line x1={from.x} x2={p.x} y1={from.y} y2={p.y} strokeWidth="1.7" />}
                      <circle cx={p.x} cy={p.y} r="2" fill="currentColor">
                        <title>
                          {utc(m.time)} UTC · {k} · {pct(iv)}
                        </title>
                      </circle>
                    </g>
                  );
                })}
              </g>
            ))}
          </svg>
        )}
      </section>
      <section title="Spot ± spot × ATM IV × square root of elapsed years. Fixed annualized IV.">
        <strong>Implied range · 1σ</strong>
        <p>
          ATM {pct(data.atmIv ?? undefined)} · {utc(end)} UTC
        </p>
        <b>
          {range
            ? '$' +
              Math.round(range[0]).toLocaleString('en-US') +
              ' – $' +
              Math.round(range[1]).toLocaleString('en-US')
            : 'Unavailable'}
        </b>
        <p>Dashed projection · fixed IV</p>
      </section>
      <section title="Selected expiry · shared Flow tape. Missing trade IV or index uses the snapshot mark or spot. Identified blocks and combos excluded.">
        <strong>Taker delta · 5m buckets / 1h</strong>
        {flow ? (
          <>
            <p>
              {flow.used ? signed(flow.buckets.reduce((n, b) => n + b.btc, 0)) + ' BTC · ' : ''}
              {flow.used} used · {flow.estimated ?? 0} with snapshot inputs · {flow.excluded}{' '}
              excluded{' '}
              {flow.latest && <> · last {new Date(flow.latest).toISOString().slice(11, 19)} UTC</>}
            </p>
            {!flow.used ? (
              <p>No eligible trades</p>
            ) : (
              <svg
                viewBox="0 0 400 72"
                preserveAspectRatio="none"
                aria-label="Estimated taker delta in BTC"
              >
                <path d="M0 36H400" stroke="#506275" />
                {flow.buckets.map((b, i) => {
                  const height = (32 * Math.abs(b.btc)) / peak;
                  return (
                    <rect
                      key={b.time}
                      x={i * 33.33 + 2}
                      y={b.btc > 0 ? 36 - height : 36}
                      width="29"
                      height={b.count ? Math.max(1, height) : 0}
                      fill={b.btc > 0 ? '#49d6aa' : '#fa667b'}
                    >
                      <title>
                        {utc(b.time)} UTC · {signed(b.btc)} BTC · {b.count} trades
                      </title>
                    </rect>
                  );
                })}
              </svg>
            )}
          </>
        ) : (
          <p>Flow unavailable for this recording</p>
        )}
      </section>
    </div>
  );
}
