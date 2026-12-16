import { createContext, useContext, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchJson } from '@lib/http';
import { ImpactResponseSchema } from '@oggregator/protocol';
import styles from './Impact.module.css';

export function useImpact(id: string | null) {
  return useQuery({
    queryKey: ['news-impact', id],
    queryFn: async () =>
      ImpactResponseSchema.parse(
        await fetchJson<unknown>(
          '/news/impact' + (id === null ? '?flags=1' : id ? '?id=' + encodeURIComponent(id) : ''),
        ),
      ),
    refetchInterval: 5000,
    gcTime: 30000,
  });
}
type Report = NonNullable<ReturnType<typeof useImpact>['data']>;
export const ImpactContext = createContext<{
  events: Report['events'];
  open: (id: string) => void;
} | null>(null);
export function ImpactFlag({ id }: { id: string }) {
  const context = useContext(ImpactContext);
  const event = context?.events.find((e) => e.id === id);
  if (!event) return null;
  const strong = (event.peak ?? 0) >= 0.5;
  return (
    <button
      className={styles.flag}
      data-strong={strong}
      title={strong ? 'At least one move ≥ 0.50% · open Impact' : 'Open reaction tracking'}
      onClick={() => context?.open(id)}
    >
      ⚑
    </button>
  );
}
function pct(n: number | undefined) {
  return n === undefined ? '—' : (n > 0 ? '+' : '') + n.toFixed(2) + '%';
}
function label(w: number) {
  return Math.abs(w) >= 3600 ? w / 3600 + 'h' : Math.abs(w) >= 60 ? w / 60 + 'm' : w + 's';
}
export function ImpactPanel({ report, select }: { report: Report; select: (id: string) => void }) {
  const { selected: e, events, sectors, history, windows } = report;
  const [sector, filter] = useState('');
  const last = windows.filter((w) => w > 0 && e?.samples[w]).at(-1);
  const moves = last ? (e?.samples[last] ?? {}) : {};
  const prices = Object.values(moves);
  const assets = Object.keys(sectors)
    .filter((s) => !sector || sectors[s] === sector)
    .sort((a, b) => Math.abs(moves[b] ?? 0) - Math.abs(moves[a] ?? 0));
  const sorted = [...prices].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length
    ? (sorted[middle]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2
    : 0;
  return (
    <section className={styles.panel}>
      <strong>
        MARKET IMPACT · {report.fresh}/{Object.keys(sectors).length} priced ·{' '}
        {new Set(Object.values(sectors)).size} sectors
      </strong>
      {!e ? (
        <p>Waiting for a new red, yellow or quantum headline with price observations.</p>
      ) : (
        <>
          <select
            aria-label="Tracked story"
            value={e.id}
            onChange={(ev) => select(ev.target.value)}
          >
            {events.map((item) => (
              <option key={item.id} value={item.id}>
                {new Date(item.detected).toLocaleString()} · {item.text.slice(0, 115)}
              </option>
            ))}
          </select>
          <h3>{e.text}</h3>
          <p>
            {e.topic} · Detected {new Date(e.detected).toLocaleString()} · Publication to detection{' '}
            {Math.round((e.detected - e.published) / 1000)}s
          </p>
          <strong>
            {!e.samples[0]
              ? 'Missing baseline'
              : last
                ? label(last) +
                  ' after detection · ' +
                  prices.filter((p) => p > 0).length +
                  ' up / ' +
                  prices.filter((p) => p < 0).length +
                  ' down · ' +
                  prices.filter((p) => Math.abs(p) >= 0.5).length +
                  ' moved ≥ 0.50%'
                : 'Awaiting prices'}
          </strong>
          <select aria-label="Sector" value={sector} onChange={(ev) => filter(ev.target.value)}>
            <option value="">All sectors</option>
            {[...new Set(Object.values(sectors))].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <p>
            Bybit perpetual returns · Excess vs basket median at latest window · Negative windows
            end at detection. Dashes indicate pending or unavailable samples.
          </p>
          <p>
            History uses earlier same-topic events at 15m. Delay is the median first observed move ≥
            0.50% among crossings. Associations only.
          </p>
          <div className={styles.grid}>
            <table>
              <thead>
                <tr>
                  {[
                    'Asset',
                    'Latest',
                    'Excess',
                    'Prior n',
                    'Median 15m',
                    'Down',
                    'Delay',
                    ...windows.filter(Boolean).map(label),
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {assets.map((s) => {
                  const h = history[s],
                    move = moves[s];
                  return (
                    <tr key={s}>
                      <th title={sectors[s]}>{s}</th>
                      <td>{pct(move)}</td>
                      <td>{pct(move === undefined ? undefined : move - median)}</td>
                      <td>{h?.count ?? 0}</td>
                      <td>{pct(h?.median)}</td>
                      <td>{h ? h.negative + '/' + h.count : '—'}</td>
                      <td>{h?.delay ? h.delay + 's' : '—'}</td>
                      {windows.filter(Boolean).map((w) => {
                        const n = e.samples[w]?.[s];
                        return (
                          <td
                            key={w}
                            style={{ color: n ? (n > 0 ? '#42ce9c' : '#ff6579') : undefined }}
                          >
                            {pct(n)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
