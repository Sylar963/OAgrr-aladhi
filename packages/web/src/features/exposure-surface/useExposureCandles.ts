import { useEffect, useMemo, useReducer } from 'react';
import { liveCandles, spotLifetime, type StreamBar } from './displayData';

type Bars = StreamBar['bar'][];
export function useExposureCandles(
  replay: boolean,
  recorded: Bars | undefined,
  history: Bars | undefined,
  historyAt: number,
  stream: StreamBar[],
) {
  const [revision, expire] = useReducer((n: number) => n + 1, 0);
  const snapshot = useMemo(() => {
    if (replay) return { spot: null, bars: recorded ?? [], deadline: 0 };
    const now = Date.now();
    const current = liveCandles(history ?? [], stream, now, historyAt);
    const minute = Math.floor(now / 60000) * 60000;
    const tick = stream.find((s) => s.bar.timestamp === minute);
    const deadline =
      tick && current.spot !== null ? Math.min(tick.received + spotLifetime, minute + 60000) : 0;
    return { ...current, deadline };
  }, [replay, recorded, history, historyAt, stream, revision]);
  useEffect(() => {
    if (!snapshot.deadline) return;
    const timer = setTimeout(expire, Math.max(0, snapshot.deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [snapshot.deadline, revision]);
  return snapshot;
}
