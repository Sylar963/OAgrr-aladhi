import type { PaperTradeMarkLeg, PaperTradeMarkStore, PersistedPaperTradeMark } from '@oggregator/db';
import { PAPER_TRADE_FOLLOW_SAMPLE_MS, type PaperTradeDetailDto } from '@oggregator/protocol';
import type { QuoteBook, QuoteProvider } from '@oggregator/trading';
import type { VenueId } from '@oggregator/core';
import { settlementInstant } from './paper-trade-follow.js';

export interface FollowedLeg {
  expiry: string;
  strike: number;
  optionRight: 'call' | 'put';
  netQuantity: number;
  venue: VenueId;
}

export interface FollowedTrade {
  tradeId: string;
  underlying: string;
  legs: FollowedLeg[];
}

export interface PaperTradeFollowerDeps {
  store: PaperTradeMarkStore;
  quotes: Pick<QuoteProvider, 'getBooks'>;
  underlyingPrice: (underlying: string) => number | null;
  loadOpenTrades: () => Promise<PaperTradeDetailDto[]>;
  subscribe: (listener: (trade: PaperTradeDetailDto) => void) => () => void;
  log: { info: (obj: object, msg: string) => void; warn: (obj: object, msg: string) => void };
  now?: () => number;
  intervalMs?: number;
}

/** Open paper trades with option legs become forward tests; the rest are ignored. */
export function followedTradeFromDetail(detail: PaperTradeDetailDto): FollowedTrade | null {
  if (detail.status !== 'open') return null;
  const venueByContract = new Map<string, VenueId>();
  for (const fill of [...detail.fills].sort((a, b) => Date.parse(a.filledAt) - Date.parse(b.filledAt))) {
    venueByContract.set(`${fill.expiry}|${fill.strike}|${fill.optionRight}`, fill.venue as VenueId);
  }
  const legs = detail.legs
    .filter((leg) => leg.netQuantity !== 0)
    .map((leg): FollowedLeg => ({
      expiry: leg.expiry,
      strike: leg.strike,
      optionRight: leg.optionRight,
      netQuantity: leg.netQuantity,
      venue:
        venueByContract.get(`${leg.expiry}|${leg.strike}|${leg.optionRight}`) ??
        ((leg.marketSourceVenue as VenueId | null) ?? 'deribit'),
    }));
  return legs.length > 0 ? { tradeId: detail.id, underlying: detail.underlying, legs } : null;
}

/**
 * Samples every open paper trade on wall-clock 10-minute boundaries until its legs expire:
 * the underlying price plus each leg's mark and closing touch. The trade list comes from
 * in-process paper events after one load at boot, so sampling never reads the database.
 */
export class PaperTradeFollower {
  private readonly trades = new Map<string, FollowedTrade>();
  private readonly now: () => number;
  private readonly intervalMs: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribe: (() => void) | null = null;
  private sampling = false;
  private disposed = false;

  constructor(private readonly deps: PaperTradeFollowerDeps) {
    this.now = deps.now ?? Date.now;
    this.intervalMs = deps.intervalMs ?? PAPER_TRADE_FOLLOW_SAMPLE_MS;
  }

  async start(): Promise<void> {
    this.unsubscribe = this.deps.subscribe((trade) => this.track(trade));
    try {
      for (const detail of await this.deps.loadOpenTrades()) this.track(detail);
    } catch (err: unknown) {
      this.deps.log.warn({ err: String(err) }, 'paper trade follower boot load failed');
    }
    this.deps.log.info({ trades: this.trades.size }, 'paper trade follower started');
    this.scheduleNext();
  }

  track(detail: PaperTradeDetailDto): void {
    const followed = followedTradeFromDetail(detail);
    if (followed) this.trades.set(followed.tradeId, followed);
    else this.trades.delete(detail.id);
  }

  followedTradeIds(): string[] {
    return [...this.trades.keys()];
  }

  async sampleOnce(): Promise<number> {
    if (this.sampling) return 0;
    this.sampling = true;
    try {
      const now = this.now();
      const ts = Math.floor(now / this.intervalMs) * this.intervalMs;
      const rows: PersistedPaperTradeMark[] = [];
      for (const trade of this.trades.values()) {
        const live = trade.legs.filter((leg) => settlementInstant(leg.expiry) > now);
        if (live.length === 0) continue;
        const legs: PaperTradeMarkLeg[] = [];
        let chainUnderlying: number | null = null;
        for (const leg of live) {
          const book = await this.bookFor(trade.underlying, leg);
          chainUnderlying ??= book?.underlyingPriceUsd ?? null;
          legs.push({
            expiry: leg.expiry,
            strike: leg.strike,
            optionRight: leg.optionRight,
            netQuantity: leg.netQuantity,
            venue: leg.venue,
            markUsd: book?.markUsd ?? null,
            bidUsd: book?.bidUsd ?? null,
            askUsd: book?.askUsd ?? null,
            closeFeeUsd: (leg.netQuantity > 0 ? book?.bidTakerFeeUsd : book?.askTakerFeeUsd) ?? null,
          });
        }
        rows.push({
          tradeId: trade.tradeId,
          ts: new Date(ts),
          underlying: trade.underlying,
          underlyingPriceUsd: this.deps.underlyingPrice(trade.underlying) ?? chainUnderlying,
          legs,
        });
      }
      await this.deps.store.writeMany(rows);
      return rows.length;
    } finally {
      this.sampling = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe?.();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async bookFor(underlying: string, leg: FollowedLeg): Promise<QuoteBook | null> {
    try {
      const books = await this.deps.quotes.getBooks(
        { underlying, expiry: leg.expiry, strike: leg.strike, optionRight: leg.optionRight },
        [leg.venue],
      );
      return books.find((book) => book.venue === leg.venue) ?? null;
    } catch (err: unknown) {
      this.deps.log.warn({ err: String(err), venue: leg.venue }, 'paper trade follower quote failed');
      return null;
    }
  }

  private scheduleNext(): void {
    if (this.disposed) return;
    const now = this.now();
    const delay = this.intervalMs - (now % this.intervalMs);
    this.timer = setTimeout(() => {
      void this.sampleOnce()
        .catch((err: unknown) => this.deps.log.warn({ err: String(err) }, 'paper trade follower sample failed'))
        .finally(() => this.scheduleNext());
    }, delay);
    this.timer.unref?.();
  }
}
