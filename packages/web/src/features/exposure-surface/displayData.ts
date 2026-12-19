import type { ExposureResponse } from '@oggregator/protocol';

type Bar = NonNullable<ExposureResponse['replay']>['candles'][number];
export type StreamBar = { bar: Bar; received: number };
export const spotLifetime = 10000;

export function liveCandles(history: Bar[], stream: StreamBar[], now: number, historyAt = now) {
  const bars = new Map(history.map((bar) => [bar.timestamp, bar]));
  const minute = Math.floor(now / 60000) * 60000;
  let spot: number | null = null;
  for (const { bar, received } of stream) {
    if (bar.timestamp > minute) continue;
    if (bar.timestamp === minute && now - received < spotLifetime) {
      spot = bar.close;
      bars.set(bar.timestamp, bar);
    } else if (
      !bars.has(bar.timestamp) ||
      (historyAt < bar.timestamp + 60000 && received > historyAt)
    ) {
      bars.set(bar.timestamp, bar);
    }
  }
  return { spot, bars: [...bars.values()].sort((a, b) => a.timestamp - b.timestamp) };
}

const optionSuffix = /-(\d+(?:\.\d+)?)-([CP])(?:-USDT|-USDC)?$/;

export function ivDefaults(marks: ExposureResponse['marks'], spot: number | null) {
  const current = Object.keys(marks.at(-1)?.ivs ?? {});
  const options = current
    .flatMap((symbol) => {
      const match = optionSuffix.exec(symbol);
      return match
        ? [{ symbol, right: match[2], distance: Math.abs(Number(match[1]) - (spot ?? 0)) }]
        : [];
    })
    .sort((a, b) => a.distance - b.distance || a.symbol.localeCompare(b.symbol));
  return ['C', 'P'].map((right) => options.find((o) => o.right === right)?.symbol);
}

export function impliedRange(spot: number | null, iv: number | null, remaining: number) {
  if (!spot || !iv || remaining <= 0) return null;
  const width = spot * iv * Math.sqrt(remaining / 31536000000);
  return [spot - width, spot + width] as const;
}

export function priceChannel(
  data: Pick<ExposureResponse, 'marks' | 'expiryTs' | 'observedAt'>,
  bars: Bar[],
) {
  const snapshots = [...data.marks].reverse().map(({ time, ivs }) => {
    const strikes = new Map<number, number[]>();
    for (const [symbol, iv] of Object.entries(ivs)) {
      const match = optionSuffix.exec(symbol);
      if (!match) continue;
      const strike = Number(match[1]);
      const values = strikes.get(strike) ?? [];
      values.push(iv);
      strikes.set(strike, values);
    }
    return { time, strikes };
  });
  const result = [];
  for (const bar of bars) {
    const close = bar.timestamp + 60000;
    if (close > data.observedAt || close < data.observedAt - 3600000) continue;
    const mark = snapshots.find((m) => m.time <= close);
    if (!mark || close - mark.time > 450000) continue;
    let distance = Infinity,
      sum = 0,
      count = 0;
    for (const [strike, values] of mark.strikes) {
      const d = Math.abs(strike - bar.close);
      if (d > distance) continue;
      if (d < distance) {
        distance = d;
        sum = count = 0;
      }
      for (const v of values) {
        sum += v;
        count++;
      }
    }
    const range = impliedRange(bar.close, count ? sum / count : null, data.expiryTs - close);
    if (range) result.push({ time: close, range });
  }
  return result;
}
