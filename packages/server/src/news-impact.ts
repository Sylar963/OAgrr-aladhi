import {
  feedLogger,
  NewsCursorError,
  impactHistory,
  impactWindows,
  impactTopic,
  sampleImpact,
  type MarketFrame,
  type NewsDeliveryJournal,
  type PerpTickerRuntime,
} from '@oggregator/core';
import { appendJsonLines, readJsonLines, rewriteJsonLines, type NewsStore } from '@oggregator/db';
import { ImpactEventSchema, type ImpactEvent } from '@oggregator/protocol';
import type { NewsRelevanceEngine } from './news-relevance.js';
import { SECTOR_BASKETS, memberDef } from './sectors/baskets.js';

const universe = SECTOR_BASKETS.flatMap((b) =>
  b.members.map((m) => ({ ...memberDef(m), sector: b.name })),
);
const sectors = Object.fromEntries(universe.map((m) => [m.symbol, m.sector]));
const log = feedLogger('news-impact');
const day = 86400000;
export class NewsImpact {
  private frames: MarketFrame[] = [];
  private records = new Map<string, ImpactEvent>();
  private active = new Set<ImpactEvent>();
  private dirty = new Set<string>();
  private started = false;
  private timer?: NodeJS.Timeout;
  private path = (process.env['NEWS_CACHE_PATH'] ?? '.cache/news-items.ndjson') + '.impact';
  start(feed: PerpTickerRuntime, journal: NewsDeliveryJournal, ranking: NewsRelevanceEngine) {
    for (const e of readJsonLines(
      this.path,
      (v) => ({
        ...ImpactEventSchema.parse(v),
        synced: typeof v === 'object' && v !== null && 'synced' in v && v.synced === true,
      }),
      log,
    )) {
      const { synced, ...row } = e;
      this.records.set(row.id, row);
      if (!synced) this.dirty.add(row.id);
    }
    this.started = true;
    for (const e of this.records.values()) {
      if (e.detected > Date.now() - day) this.active.add(e);
    }
    let cursor = journal.cursor;
    let busy = false;
    this.timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const page = journal.page(cursor, 200);
        for (const entry of page.events) {
          if (entry.backfill || this.records.has(entry.observation.id)) continue;
          if (entry.revision > 1) ranking.invalidate(entry.observation.id);
          const item = ranking.annotate([entry.observation])[0]!;
          if (
            item.relevance.repeat ||
            (item.relevance.tier === 'normal' && !/quantum|elliptic curve/i.test(item.text))
          )
            continue;
          const e: ImpactEvent = {
            id: item.id,
            text: item.text,
            topic: impactTopic(item.text, item.relevance.tags),
            published: item.timestamp,
            detected: entry.receivedAt,
            samples: {},
            times: {},
          };
          for (const w of [0, -60, -300, -1800]) {
            const target = e.detected + w * 1000;
            const frame = [...this.frames].reverse().find((f) => f.at <= target);
            if (frame && target - frame.at <= 3000) sampleImpact(e, frame, w);
          }
          this.records.set(e.id, e);
          this.active.add(e);
          this.save(e);
        }
        cursor = page.nextCursor;
        const snap = await feed.getSnapshot();
        if (
          !this.timer ||
          snap.fetchedAt === this.frames.at(-1)?.at ||
          Date.now() - snap.fetchedAt > 3000
        )
          return;
        const frame: MarketFrame = { at: snap.fetchedAt, prices: {} };
        for (const m of universe) {
          const price = snap.tickers.get(m.bybit)?.lastPrice;
          if (price && Number.isFinite(price)) frame.prices[m.symbol] = price / m.scale;
        }
        this.frames.push(frame);
        while (this.frames[0]!.at < frame.at - 1810000) this.frames.shift();
        for (const e of this.active) {
          const age = frame.at - e.detected;
          if (age > day + 3000 || !e.samples[0]) {
            this.active.delete(e);
            continue;
          }
          for (const w of impactWindows) {
            if (
              w <= 0 ||
              e.samples[w] ||
              age < w * 1000 ||
              age - w * 1000 >= Math.min(3000, w * 1000)
            )
              continue;
            sampleImpact(e, frame, w);
            this.save(e);
          }
        }
      } catch (err) {
        if (err instanceof NewsCursorError) cursor = journal.cursor;
        log.warn({ err: String(err) }, 'News impact sampling failed');
      } finally {
        busy = false;
      }
    }, 1000);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
    delete this.timer;
  }
  private save(e: ImpactEvent) {
    this.dirty.add(e.id);
    appendJsonLines(this.path, [e], (v) => v);
  }
  async flush(store: NewsStore) {
    if (!this.started) return;
    const ids = this.dirty;
    this.dirty = new Set();
    try {
      if (store.writeImpact)
        await store.writeImpact([...ids].flatMap((id) => this.records.get(id) ?? []));
    } catch (err) {
      for (const id of ids) this.dirty.add(id);
      throw err;
    }
    for (const [id, e] of this.records)
      if (e.detected < Date.now() - 90 * day) this.records.delete(id);
    rewriteJsonLines(this.path, [...this.records.values()], (v) => ({
      ...v,
      synced: !!store.writeImpact && !this.dirty.has(v.id),
    }));
  }
  report(id?: string, flagsOnly = false) {
    const all = [...this.records.values()];
    const selected = flagsOnly ? null : ((id ? this.records.get(id) : all.at(-1)) ?? null);
    const frame = this.frames.at(-1);
    return {
      sectors,
      windows: impactWindows,
      fresh: frame && Date.now() - frame.at < 3000 ? Object.keys(frame.prices).length : 0,
      events: all
        .slice(-200)
        .reverse()
        .map(({ samples, times, ...e }) => {
          const window = impactWindows.filter((w) => w > 0 && samples[w]).at(-1);
          const moves = Object.values(window ? (samples[window] ?? {}) : {});
          if (flagsOnly) e.text = '';
          return { ...e, peak: moves.length ? Math.max(...moves.map(Math.abs)) : null };
        }),
      selected,
      history: selected ? impactHistory(all, selected) : {},
    };
  }
}
