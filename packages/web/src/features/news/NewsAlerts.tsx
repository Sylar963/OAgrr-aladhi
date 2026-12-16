import { useEffect, useState, useCallback } from 'react';
import { wsUrl } from '@lib/http';
import { NewsStreamMessageSchema, type NewsDeliveryEvent } from '@oggregator/protocol';
import styles from './Impact.module.css';

const key = 'ogg.news.alerts.';
const defaults = { critical: true, watch: true, sound: false, desktop: false };
function enabled(k: keyof typeof defaults) {
  const saved = localStorage.getItem(key + k);
  return saved === null ? defaults[k] : saved === 'true';
}
let audio: AudioContext | undefined;
function chime() {
  if (!window.AudioContext) return;
  audio ??= new AudioContext();
  void audio.resume().catch(() => {});
  const tone = audio.createOscillator(),
    gain = audio.createGain();
  gain.gain.setValueAtTime(0.08, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
  tone.connect(gain).connect(audio.destination);
  tone.start();
  tone.stop(audio.currentTime + 0.4);
}
export function AlertSettings() {
  const [prefs, setPrefs] = useState(() => ({
    ...defaults,
    critical: enabled('critical'),
    watch: enabled('watch'),
    sound: enabled('sound'),
    desktop: enabled('desktop'),
  }));
  return (
    <details className={styles.settings}>
      <summary>Alerts</summary>
      <div>
        {(['critical', 'watch', 'sound', 'desktop'] as const).map((k) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={prefs[k]}
              onChange={async (event) => {
                let on = event.target.checked;
                if (k === 'desktop' && on)
                  on =
                    'Notification' in window &&
                    (await Notification.requestPermission()) === 'granted';
                if (k === 'sound' && on) chime();
                localStorage.setItem(key + k, String(on));
                setPrefs((old) => ({ ...old, [k]: on }));
              }}
            />
            {
              {
                critical: 'Red · until dismissed',
                watch: 'Yellow · 12 seconds',
                sound: 'Sound',
                desktop: 'Desktop when hidden',
              }[k]
            }
          </label>
        ))}
      </div>
    </details>
  );
}
function WatchExpiry({ id, dismiss }: { id: string; dismiss: (id: string) => void }) {
  useEffect(() => {
    const timer = window.setTimeout(() => dismiss(id), 12000);
    return () => window.clearTimeout(timer);
  }, [id, dismiss]);
  return null;
}
export function NewsAlerts({ open }: { open: () => void }) {
  const [items, set] = useState<NewsDeliveryEvent[]>([]);
  const dismiss = useCallback(
    (id: string) => set((old) => old.filter((x) => x.observation.id !== id)),
    [],
  );
  useEffect(() => {
    let closed = false,
      socket: WebSocket,
      cursor = '';
    const timers = new Set<number>();
    function later(fn: () => void, delay: number) {
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        fn();
      }, delay);
      timers.add(timer);
    }
    function show(entry: NewsDeliveryEvent) {
      const tier = entry.alertTier;
      if (
        !tier ||
        tier === 'normal' ||
        !enabled(tier) ||
        entry.backfill ||
        Date.now() - entry.receivedAt > 60000
      )
        return;
      const { id, text } = entry.observation;
      function notify() {
        if (closed) return;
        const recent = (localStorage.getItem(key + 'recent') ?? '').split('|');
        const token = encodeURIComponent(id);
        if (recent.includes(token + 'critical') || recent.includes(token + tier)) return;
        localStorage.setItem(key + 'recent', [token + tier, ...recent].slice(0, 300).join('|'));
        set((old) => [entry, ...old.filter((x) => x.observation.id !== id)]);

        if (enabled('sound')) chime();
        if (
          document.hidden &&
          enabled('desktop') &&
          'Notification' in window &&
          Notification.permission === 'granted'
        ) {
          try {
            new Notification('Oggregator · ' + tier, { body: text, tag: id });
          } catch {}
        }
      }
      const claim = () =>
        navigator.locks ? void navigator.locks.request(key + 'claim', notify) : notify();
      if (document.hidden) later(claim, 300);
      else claim();
    }
    function connect() {
      const base = import.meta.env.VITE_WS_URL;
      const url = new URL(base ? base.replace(/\/$/, '') + '/ws/news' : wsUrl('/ws/news'));
      url.searchParams.set('alerts', '1');
      if (cursor) url.searchParams.set('after', cursor);
      socket = new WebSocket(url);
      socket.onmessage = (event) => {
        const parsed = NewsStreamMessageSchema.safeParse(JSON.parse(event.data));
        if (!parsed.success) return;
        const msg = parsed.data;
        if (msg.type === 'events') {
          cursor = msg.page.nextCursor;
          msg.page.events.forEach(show);
        } else if (msg.type === 'error') cursor = '';
        else cursor = msg.cursor;
      };
      socket.onclose = () => {
        if (!closed) later(connect, 3000);
      };
    }
    connect();
    return () => {
      closed = true;
      socket.close();
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, []);
  return (
    <aside aria-live="polite" className={styles.stack}>
      {items.slice(0, 3).map(({ observation: o, alertTier: t }) => (
        <section key={o.id} data-tier={t}>
          {t === 'watch' && <WatchExpiry id={o.id} dismiss={dismiss} />}
          <button onClick={() => dismiss(o.id)} aria-label="Dismiss headline">
            ×
          </button>
          <strong>
            {t} · {o.handle ?? o.source}
          </strong>
          <p>{o.text.slice(0, 280)}</p>
          <button
            onClick={() => {
              open();
              dismiss(o.id);
            }}
          >
            Open News ↗
          </button>
        </section>
      ))}
      {items.length > 3 && <section>{items.length - 3} more alerts · dismiss to review</section>}
    </aside>
  );
}
