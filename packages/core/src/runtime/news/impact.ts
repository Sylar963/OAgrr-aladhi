import type { ImpactEvent } from '@oggregator/protocol';

export const impactWindows = [
  -1800, -300, -60, 0, 1, 5, 15, 30, 60, 300, 900, 1800, 3600, 14400, 86400,
];
export type MarketFrame = { at: number; prices: Record<string, number> };
export function impactTopic(text: string, tags: string[]) {
  if (/quantum|elliptic curve/i.test(text))
    return /bitcoin|btc|ecdsa|private key/i.test(text) ? 'Quantum · crypto' : 'Quantum research';
  if (/hack|breach|cyberattack|exploit/i.test(text)) {
    if (/government|department|agency|ministry/i.test(text)) return 'Government breach';
    if (/exchange|binance|coinbase|bybit/i.test(text)) return 'Exchange incident';
    return 'Security incident';
  }
  return tags[0] ?? 'Other';
}
export function sampleImpact(event: ImpactEvent, frame: MarketFrame, window: number) {
  const base = event.samples[0];
  if (window !== 0 && !base) return;
  const values: Record<string, number> = {};
  for (const [symbol, price] of Object.entries(frame.prices)) {
    const initial = base?.[symbol];
    if (window === 0) values[symbol] = price;
    else if (initial && price > 0)
      values[symbol] = 100 * (window < 0 ? initial / price - 1 : price / initial - 1);
  }
  event.samples[window] = values;
  event.times[window] = frame.at;
}
export function median(values: number[]) {
  values.sort((a, b) => a - b);
  const i = Math.floor(values.length / 2);
  return values.length % 2 ? values[i]! : (values[i - 1]! + values[i]!) / 2;
}
export function impactHistory(events: ImpactEvent[], current: ImpactEvent) {
  const groups = new Map<string, { moves: number[]; delays: number[] }>();
  for (const e of events) {
    if (
      e.topic !== current.topic ||
      e.topic === 'Other' ||
      (e.times[900] ?? Infinity) >= current.detected
    )
      continue;
    for (const [symbol, move] of Object.entries(e.samples[900] ?? {})) {
      const group = groups.get(symbol) ?? { moves: [], delays: [] };
      group.moves.push(move);
      const delay = impactWindows.find(
        (w) => w > 0 && w <= 900 && Math.abs(e.samples[w]?.[symbol] ?? 0) >= 0.5,
      );
      if (delay) group.delays.push(delay);
      groups.set(symbol, group);
    }
  }
  return Object.fromEntries(
    [...groups].map(([key, { moves, delays }]) => [
      key,
      {
        count: moves.length,
        median: median(moves),
        negative: moves.filter((x) => x < 0).length,
        delay: delays.length ? median(delays) : null,
      },
    ]),
  );
}
