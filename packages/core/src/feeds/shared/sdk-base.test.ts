import { describe, expect, it, vi } from 'vitest';
import { SdkBaseAdapter, type CachedInstrument, type LiveQuote } from './sdk-base.js';
import type { ChainRequest, VenueOptionChain, VenueStatus } from '../../core/types.js';
import type { StreamHandlers, VenueCapabilities } from './types.js';
import type { VenueId } from '../../types/common.js';
import { EMPTY_GREEKS } from '../../core/types.js';

class TestSdkAdapter extends SdkBaseAdapter {
  readonly venue: VenueId = 'binance';
  override readonly capabilities: VenueCapabilities = {
    optionChain: true,
    greeks: true,
    websocket: true,
  };

  protected initClients(): void {}
  protected async fetchInstruments(): Promise<CachedInstrument[]> {
    return [];
  }
  protected async subscribeChain(): Promise<void> {}
  protected async unsubscribeAll(): Promise<void> {}

  getRequestRefCount(underlying: string, expiry: string): number {
    return this.requestRefCounts.get(`${underlying}:${expiry}`) ?? 0;
  }

  getHandlerRefCount(handlers: StreamHandlers): number {
    return this.handlerRefCounts.get(handlers) ?? 0;
  }

  hasHandler(handlers: StreamHandlers): boolean {
    return this.deltaHandlers.has(handlers);
  }

  addInstrument(instrument: CachedInstrument): void {
    this.instruments.push(instrument);
    this.instrumentMap.set(instrument.exchangeSymbol, instrument);
    this.symbolIndex.set(instrument.symbol, instrument.exchangeSymbol);
  }

  addHandler(handlers: StreamHandlers, chainKeys = ['BTC:2026-03-27']): void {
    this.deltaHandlers.add(handlers);
    this.retainDeltaChains(chainKeys);
  }

  publish(updates: Array<{ exchangeSymbol: string; quote: LiveQuote }>): void {
    this.emitQuoteUpdates(updates);
  }

  publishHealth(health: NonNullable<VenueStatus['health']>): void {
    this.emitStatus(health.exchangeState, 'exchange status', health);
  }

  normalize(raw: number | null, instrument: CachedInstrument) {
    return this.normPrice(raw, instrument);
  }

  sweep(now?: number): CachedInstrument[] {
    return this.sweepExpiredInstruments(now);
  }

  listCached(): CachedInstrument[] {
    return [...this.instruments];
  }

  override async fetchOptionChain(request: ChainRequest): Promise<VenueOptionChain> {
    return super.fetchOptionChain(request);
  }
}

function createInstrument(
  exchangeSymbol: string,
  strike: number,
  inverse = false,
): CachedInstrument {
  return {
    symbol: `BTC/USD:USDT-260327-${strike}-C`,
    exchangeSymbol,
    base: 'BTC',
    quote: 'USDT',
    settle: 'USDT',
    expiry: '2026-03-27',
    strike,
    right: 'call',
    inverse,
    contractSize: 1,
    tickSize: 0.1,
    minQty: 0.1,
    makerFee: 0.0002,
    takerFee: 0.0005,
  };
}

function createQuote(timestamp: number): LiveQuote {
  return {
    bidPrice: 100,
    askPrice: 110,
    bidSize: 1,
    askSize: 2,
    markPrice: 105,
    lastPrice: 106,
    underlyingPrice: 70_000,
    indexPrice: 69_900,
    volume24h: 5,
    openInterest: 10,
    openInterestUsd: 700_000,
    volume24hUsd: 350_000,
    greeks: { ...EMPTY_GREEKS, markIv: 0.5 },
    timestamp,
  };
}

describe('SdkBaseAdapter', () => {
  it('replays retained exchange health immediately to a new subscription', async () => {
    const adapter = new TestSdkAdapter();
    adapter.addInstrument(createInstrument('BTC-260327-70000-C', 70_000));
    const health: NonNullable<VenueStatus['health']> = {
      code: 'index-lock',
      scope: 'indices',
      affectedIndices: ['sol_eth'],
      exchangeState: 'degraded',
    };
    adapter.publishHealth(health);
    const onStatus = vi.fn<(status: VenueStatus) => void>();
    const release = await adapter.subscribe(
      { underlying: 'BTC', expiry: '2026-03-27' },
      { onDelta: vi.fn(), onStatus },
    );
    expect(onStatus.mock.calls.map(([status]) => status.state)).toEqual(['connected', 'degraded']);
    expect(onStatus.mock.lastCall?.[0].health).toEqual(health);
    await release();
  });

  it('fans out one batched delta callback for multiple quote updates', () => {
    const adapter = new TestSdkAdapter();
    adapter.addInstrument(createInstrument('BTC-260327-70000-C', 70_000));
    adapter.addInstrument(createInstrument('BTC-260327-80000-C', 80_000));

    const onDelta = vi.fn<(deltas: unknown[]) => void>();
    adapter.addHandler({ onDelta, onStatus: vi.fn() });

    adapter.publish([
      { exchangeSymbol: 'BTC-260327-70000-C', quote: createQuote(1) },
      { exchangeSymbol: 'BTC-260327-80000-C', quote: createQuote(2) },
    ]);

    expect(onDelta).toHaveBeenCalledTimes(1);
    const [deltas] = onDelta.mock.calls[0] ?? [];
    expect(deltas).toHaveLength(2);
  });

  it('skips delta building for chains without a live subscriber', async () => {
    const adapter = new TestSdkAdapter();
    const front = createInstrument('BTC-260327-70000-C', 70_000);
    const back = {
      ...createInstrument('BTC-260626-70000-C', 70_000),
      symbol: 'BTC/USD:USDT-260626-70000-C',
      expiry: '2026-06-26',
    };
    adapter.addInstrument(front);
    adapter.addInstrument(back);

    const onDelta = vi.fn<(deltas: Array<{ symbol: string }>) => void>();
    const release = await adapter.subscribe(
      { underlying: 'BTC', expiry: '2026-03-27' },
      { onDelta, onStatus: vi.fn() },
    );

    adapter.publish([
      { exchangeSymbol: front.exchangeSymbol, quote: createQuote(1) },
      { exchangeSymbol: back.exchangeSymbol, quote: createQuote(1) },
    ]);
    expect(onDelta.mock.calls[0]?.[0].map((delta) => delta.symbol)).toEqual([front.symbol]);

    await release();
    adapter.addHandler({ onDelta, onStatus: vi.fn() }, []);
    adapter.publish([{ exchangeSymbol: front.exchangeSymbol, quote: createQuote(2) }]);
    expect(onDelta).toHaveBeenCalledTimes(1);
  });

  it('keeps per-base prices and side-specific fees identical in snapshots and deltas', async () => {
    const adapter = new TestSdkAdapter();
    const instrument = {
      ...createInstrument('BTC-260327-70000-C', 70_000),
      contractSize: 0.01,
      contractMultiplierBase: 0.01,
      minQty: 1,
      lotSize: 1,
    };
    const onDelta = vi.fn<(deltas: unknown[]) => void>();
    adapter.addInstrument(instrument);
    adapter.addHandler({ onDelta, onStatus: vi.fn() });

    adapter.publish([{ exchangeSymbol: instrument.exchangeSymbol, quote: createQuote(Date.now()) }]);
    const chain = await adapter.fetchOptionChain({ underlying: 'BTC', expiry: '2026-03-27' });
    const snapshotQuote = chain.contracts[instrument.symbol]?.quote;
    const [deltas] = onDelta.mock.calls[0] ?? [];
    const deltaQuote = (deltas as Array<{ quote?: typeof snapshotQuote }>)[0]?.quote;

    expect(snapshotQuote?.bid.usdPerBase).toBe(100);
    expect(snapshotQuote?.estimatedBidFees).toEqual({ maker: 0.1, taker: 0.1 });
    expect(snapshotQuote?.estimatedAskFees).toEqual({ maker: 0.11, taker: 0.11 });
    expect(deltaQuote?.bid).toEqual(snapshotQuote?.bid);
    expect(deltaQuote?.estimatedBidFees).toEqual(snapshotQuote?.estimatedBidFees);
    expect(deltaQuote?.estimatedAskFees).toEqual(snapshotQuote?.estimatedAskFees);
  });

  it('reports unsupported requests immediately when no instruments match', async () => {
    const adapter = new TestSdkAdapter();
    const onStatus = vi.fn();

    const release = await adapter.subscribe(
      { underlying: 'AVAX_USDC', expiry: '2026-05-29' },
      { onDelta: vi.fn(), onStatus },
    );

    expect(onStatus).toHaveBeenCalledWith({
      venue: 'binance',
      state: 'down',
      ts: expect.any(Number),
      message: 'no instruments for request',
    });

    await expect(release()).resolves.toBeUndefined();
  });

  it('rolls back refcounts when the first upstream subscribe fails', async () => {
    const adapter = new TestSdkAdapter();
    const handlers = { onDelta: vi.fn(), onStatus: vi.fn() };
    adapter.addInstrument(createInstrument('BTC-260327-70000-C', 70_000));
    vi.spyOn(
      adapter as unknown as { subscribeChain: (...args: unknown[]) => Promise<void> },
      'subscribeChain',
    ).mockRejectedValue(new Error('subscribe failed'));

    await expect(
      adapter.subscribe({ underlying: 'BTC', expiry: '2026-03-27' }, handlers),
    ).rejects.toThrow('subscribe failed');

    expect(adapter.getRequestRefCount('BTC', '2026-03-27')).toBe(0);
    expect(adapter.getHandlerRefCount(handlers)).toBe(0);
    expect(adapter.hasHandler(handlers)).toBe(false);
  });

  it('maps a base request to the only alias family on that venue', async () => {
    const adapter = new TestSdkAdapter();
    const subscribeChain = vi
      .spyOn(
        adapter as unknown as { subscribeChain: (...args: unknown[]) => Promise<void> },
        'subscribeChain',
      )
      .mockResolvedValue(undefined);

    adapter.addInstrument({
      ...createInstrument('AVAX_USDC-260327-9-C', 9),
      symbol: 'AVAX/USD:USDC-260327-9-C',
      base: 'AVAX_USDC',
      quote: 'USD',
      settle: 'USDC',
    });

    expect(await adapter.listExpiries('AVAX')).toEqual(['2026-03-27']);

    const release = await adapter.subscribe(
      { underlying: 'AVAX', expiry: '2026-03-27' },
      { onDelta: vi.fn(), onStatus: vi.fn() },
    );

    expect(subscribeChain).toHaveBeenCalledWith(
      'AVAX_USDC',
      '2026-03-27',
      expect.arrayContaining([expect.objectContaining({ base: 'AVAX_USDC' })]),
    );

    await release();
  });

  it('re-resolves aliases after instruments are added in place', async () => {
    const adapter = new TestSdkAdapter();
    expect(await adapter.listExpiries('AVAX')).toEqual([]);

    adapter.addInstrument({
      ...createInstrument('AVAX_USDC-260327-9-C', 9),
      symbol: 'AVAX/USD:USDC-260327-9-C',
      base: 'AVAX_USDC',
      quote: 'USD',
      settle: 'USDC',
    });
    expect(await adapter.listExpiries('AVAX')).toEqual(['2026-03-27']);

    adapter.addInstrument({
      ...createInstrument('AVAX-260424-9-C', 9),
      symbol: 'AVAX/USD:USDT-260424-9-C',
      base: 'AVAX',
      expiry: '2026-04-24',
    });
    expect(await adapter.listExpiries('AVAX')).toEqual(['2026-04-24']);
  });

  it('keeps sibling base and alias families separate on the same venue', async () => {
    const adapter = new TestSdkAdapter();
    adapter.addInstrument(createInstrument('BTC-260327-70000-C', 70_000));
    adapter.addInstrument({
      ...createInstrument('BTC_USDC-260327-70000-C', 70_000),
      symbol: 'BTC/USD:USDC-260327-70000-C',
      base: 'BTC_USDC',
      quote: 'USD',
      settle: 'USDC',
    });

    expect(await adapter.fetchOptionChain({ underlying: 'BTC', expiry: '2026-03-27' })).toMatchObject({
      contracts: { 'BTC/USD:USDT-260327-70000-C': expect.any(Object) },
    });
    expect(await adapter.fetchOptionChain({ underlying: 'BTC_USDC', expiry: '2026-03-27' })).toMatchObject({
      contracts: { 'BTC/USD:USDC-260327-70000-C': expect.any(Object) },
    });
  });

  it('does not surface stale websocket quotes as live chain data', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T00:10:01.000Z'));

    try {
      const adapter = new TestSdkAdapter();
      const instrument = createInstrument('BTC-260327-70000-C', 70_000);
      adapter.addInstrument(instrument);
      adapter.publish([{ exchangeSymbol: instrument.exchangeSymbol, quote: createQuote(Date.now() - 300_001) }]);

      const chain = await adapter.fetchOptionChain({ underlying: 'BTC', expiry: '2026-03-27' });
      const contract = chain.contracts[instrument.symbol];

      expect(contract?.quote.bid.raw).toBeNull();
      expect(contract?.quote.ask.raw).toBeNull();
      expect(contract?.quote.mark.raw).toBeNull();
      expect(contract?.quote.timestamp).toBe(0);
      expect(contract?.quote.source).toBe('rest');
    } finally {
      vi.useRealTimers();
    }
  });

  describe('sweepExpiredInstruments', () => {
    // 2026-04-24 08:00 UTC — canonical 0DTE cutoff for all venues.
    const EXPIRY_TS = Date.UTC(2026, 3, 24, 8, 0, 0);

    function createExpiring(exchangeSymbol: string, expirationTimestamp: number | null): CachedInstrument {
      return { ...createInstrument(exchangeSymbol, 70_000), expiry: '2026-04-24', expirationTimestamp };
    }

    it('removes an instrument whose expirationTimestamp has passed even when the UTC date is still today', () => {
      const adapter = new TestSdkAdapter();
      adapter.addInstrument(createExpiring('BTC-260424-70000-C', EXPIRY_TS));

      // One second after 08:00 UTC on the same UTC date.
      const removed = adapter.sweep(EXPIRY_TS + 1_000);

      expect(removed.map((i) => i.exchangeSymbol)).toEqual(['BTC-260424-70000-C']);
      expect(adapter.listCached()).toEqual([]);
    });

    it('keeps an instrument before its expirationTimestamp even on the expiry UTC date', () => {
      const adapter = new TestSdkAdapter();
      adapter.addInstrument(createExpiring('BTC-260424-70000-C', EXPIRY_TS));

      // 07:59 UTC on expiry date — not yet expired.
      const removed = adapter.sweep(EXPIRY_TS - 60_000);

      expect(removed).toEqual([]);
      expect(adapter.listCached()).toHaveLength(1);
    });

    it('falls back to date comparison when expirationTimestamp is missing', () => {
      const adapter = new TestSdkAdapter();
      adapter.addInstrument(createExpiring('BTC-260424-70000-C', null));

      // Still 2026-04-24 UTC — date-based sweep must not remove it.
      expect(adapter.sweep(EXPIRY_TS + 60_000)).toEqual([]);

      // 2026-04-25 UTC — date has rolled, date-based sweep removes it.
      const tomorrow = Date.UTC(2026, 3, 25, 0, 0, 1);
      expect(adapter.sweep(tomorrow).map((i) => i.exchangeSymbol)).toEqual(['BTC-260424-70000-C']);
    });
  });

  it('returns null USD for inverse prices until the underlying price is known', () => {
    const adapter = new TestSdkAdapter();
    const instrument = createInstrument('BTC-260327-70000-C', 70_000, true);

    adapter.addInstrument(instrument);

    expect(adapter.normalize(0.1, instrument)).toEqual({
      raw: 0.1,
      rawCurrency: 'BTC',
      usd: null,
    });

    adapter.publish([{ exchangeSymbol: instrument.exchangeSymbol, quote: createQuote(1) }]);

    expect(adapter.normalize(0.1, instrument)).toEqual({
      raw: 0.1,
      rawCurrency: 'BTC',
      usd: 7000,
    });
  });
});
