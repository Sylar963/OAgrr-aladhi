import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExposureTimelineSchema } from '@oggregator/protocol';
import { fetchJson } from '@lib/http';
import s from './Exposure.module.css';

export type Selection = { expiry: string; at: number };
export function Replay({
  current,
  prefetch,
  select,
  ready,
  playing,
  toggle,
}: {
  current: Selection | null;
  prefetch?: (point: Selection) => void;
  select: (point: Selection) => void;
  ready: boolean;
  playing: boolean;
  toggle: (on: boolean) => void;
}) {
  const timeline = useQuery({
    queryKey: ['btc-exposure-timeline'],
    queryFn: async () =>
      ExposureTimelineSchema.parse(await fetchJson<unknown>('/exposure-surface/timeline')),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const [speed, setSpeed] = useState(1);
  const entries = timeline.data ?? [];
  const expiries = [...new Set(entries.map((e) => e.expiry))].reverse();
  const expiry = current?.expiry ?? expiries[0];
  const frames = entries.filter((e) => e.expiry === expiry);
  const index = frames.findIndex((e) => e.observedAt === current?.at);
  const next = frames[index + 1]?.observedAt;
  const gap = next && current && next - current.at > 450000;
  const first = frames[0]?.observedAt;
  useEffect(() => {
    if (!current && first && expiry) select({ expiry, at: first });
  }, [current, first, expiry, select]);
  useEffect(() => {
    if (!playing || !current || !ready) return;
    if (!next || gap) {
      toggle(false);
      return;
    }
    const point = { expiry: current.expiry, at: next };
    prefetch?.(point);
    const timer = setTimeout(() => select(point), 600 / speed);
    return () => clearTimeout(timer);
  }, [playing, ready, current, next, gap, speed, select, toggle, prefetch]);
  function seek(i: number) {
    toggle(false);
    const e = frames[i];
    if (e) select({ expiry: e.expiry, at: e.observedAt });
  }
  if (!entries.length)
    return (
      <div className={s.info}>
        {timeline.isLoading
          ? 'Reading local recordings…'
          : timeline.isError
            ? 'Local archive unavailable.'
            : 'No local recordings yet. Enable BTC_EXPOSURE_RECORD on the recording server.'}
      </div>
    );
  return (
    <div className={s.controls}>
      <select
        aria-label="Recorded expiry"
        value={expiry}
        onChange={(e) => {
          toggle(false);
          const entry = entries.find((item) => item.expiry === e.target.value)!;
          select({ expiry: entry.expiry, at: entry.observedAt });
        }}
      >
        {expiries.map((d) => (
          <option key={d}>{d}</option>
        ))}
      </select>
      <button onClick={() => seek(index - 1)} disabled={index <= 0}>
        Previous
      </button>
      <button disabled={!playing && (!ready || !next || !!gap)} onClick={() => toggle(!playing)}>
        {playing ? 'Pause' : 'Play'}
      </button>
      <button onClick={() => seek(index + 1)} disabled={!next}>
        Next
      </button>
      <select
        aria-label="Playback speed"
        value={speed}
        onChange={(e) => setSpeed(Number(e.target.value))}
      >
        {[0.5, 1, 2, 4].map((v) => (
          <option value={v} key={v}>
            {v}×
          </option>
        ))}
      </select>
      <input
        className={s.timeline}
        type="range"
        min={0}
        max={frames.length - 1}
        value={Math.max(0, index)}
        aria-label="Recorded frame"
        onChange={(e) => seek(Number(e.target.value))}
      />
      <span>
        {current && new Date(current.at).toISOString().slice(0, 19).replace('T', ' ')} UTC ·{' '}
        {index + 1}/{frames.length} · 5m
      </span>
      {gap && <b>Gap of {Math.round((next - current.at) / 60000)}m · Next skips gap</b>}
    </div>
  );
}
