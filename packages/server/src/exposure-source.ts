import {
  aggregateExposure,
  captureExposure,
  exposureFlow,
  getAdapter,
  VENUE_IDS,
  type VenueId,
  type TradeEvent,
} from '@oggregator/core';
import type { ExposureFrame } from '@oggregator/protocol';
import { bookLookup } from './dealer-book-lookup.js';
import { ResponseCache } from './response-cache.js';

type Scope = VenueId | 'all';
async function bounded<T>(task: () => Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 1800);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export class ExposureSource {
  private listings = new ResponseCache<Map<VenueId, string[] | null>>(15000, 1);
  private frames = new ResponseCache<ExposureFrame>(2500, 32);
  constructor(private trades: () => TradeEvent[]) {}
  async dates(scope: Scope) {
    const lists = await this.listings.get(
      'BTC',
      async () =>
        new Map(
          await Promise.all(
            VENUE_IDS.map(
              async (venue) =>
                [venue, await bounded(() => getAdapter(venue).listExpiries('BTC'))] as const,
            ),
          ),
        ),
    );
    const venues = scope === 'all' ? VENUE_IDS : [scope];
    const expiries = [...new Set(venues.flatMap((v) => lists.get(v) ?? []))]
      .filter((date) => Date.parse(date + 'T08:00:00Z') > Date.now())
      .sort();
    return { expiries, venues, lists };
  }
  async snapshot(scope: Scope, expiry: string) {
    // A cached frame from before the slot boundary would be discarded as a duplicate by the recorder.
    const slot = Math.floor(Date.now() / 300000);
    return this.frames.get(scope + expiry + ':' + slot, async () => {
      const { venues, lists } = await this.dates(scope);
      const chains = await Promise.all(
        venues.map(async (venue) => {
          const dates = lists.get(venue);
          if (!dates || !dates.includes(expiry)) return { venue, unlisted: !!dates, chain: null };
          const chain = await bounded(() =>
            getAdapter(venue).fetchOptionChain({ underlying: 'BTC', expiry }),
          );
          return { venue, unlisted: false, chain };
        }),
      );
      const observedAt = Date.now();
      const inputs = chains.map(({ venue, unlisted, chain }) => {
        if (!chain || chain.venue !== venue) return { venue, unlisted };
        try {
          return { venue, frame: captureExposure(chain, bookLookup, observedAt).frame };
        } catch {
          return { venue, unlisted };
        }
      });
      const frame = aggregateExposure(inputs, expiry, observedAt);
      frame.flow = exposureFlow(frame, this.trades());
      return frame;
    });
  }
}
