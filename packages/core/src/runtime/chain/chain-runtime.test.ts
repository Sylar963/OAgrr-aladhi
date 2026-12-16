import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_GREEKS, type VenueOptionChain, type WsSubscriptionRequest } from '../../index.js';
import { ChainRuntime, mergeEnrichedStrikes } from './chain-runtime.js';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

const fetchOptionChainMock = vi.fn();
const getRegisteredVenuesMock = vi.fn(() => ['okx']);

vi.mock('../../core/registry.js', () => ({
  getAdapter: (venue: string) => ({
    venue,
    fetchOptionChain: fetchOptionChainMock,
  }),
  getRegisteredVenues: () => getRegisteredVenuesMock(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  fetchOptionChainMock.mockReset();
  getRegisteredVenuesMock.mockReset();
  getRegisteredVenuesMock.mockReturnValue(['okx']);
});

function request(): WsSubscriptionRequest {
  return {
    underlying: 'BTC',
    expiry: '2026-03-27',
    venues: ['okx'],
  };
}

function makeChain(timestamp: number, bidUsd: number): VenueOptionChain {
  return {
    venue: 'okx',
    underlying: 'BTC',
    expiry: '2026-03-27',
    asOf: timestamp,
    contracts: {
      'BTC/USD:BTC-260327-70000-C': {
        venue: 'okx',
        symbol: 'BTC/USD:BTC-260327-70000-C',
        exchangeSymbol: 'BTC-USD-260327-70000-C',
        base: 'BTC',
        settle: 'BTC',
        expiry: '2026-03-27',
        expiryTs: null,
        strike: 70_000,
        right: 'call',
        inverse: true,
        contractSize: 0.01,
        tickSize: null,
        minQty: null,
        makerFee: null,
        takerFee: null,
        greeks: { ...EMPTY_GREEKS, delta: 0.5, gamma: 0.01, markIv: 0.5 },
        quote: {
          bid: { raw: 0.1, rawCurrency: 'BTC', usd: bidUsd },
          ask: { raw: 0.11, rawCurrency: 'BTC', usd: bidUsd + 100 },
          mark: { raw: 0.105, rawCurrency: 'BTC', usd: bidUsd + 50 },
          last: null,
          bidSize: null,
          askSize: null,
          underlyingPriceUsd: 67_000,
          indexPriceUsd: 67_000,
          volume24h: null,
          openInterest: 100,
          openInterestUsd: 67_000,
          volume24hUsd: null,
          estimatedFees: null,
          timestamp,
          source: 'ws',
        },
      },
    },
  };
}

type ChainRuntimeInternals = {
  buildSnapshot: () => Promise<void>;
  venueListener: {
    onDelta: (
      deltas: Array<{
        venue: 'okx';
        symbol: string;
        ts: number;
        quote?: { bid?: { raw: number; rawCurrency: 'BTC'; usd: number } };
      }>,
    ) => void;
  };
  pendingBySymbol: Map<string, { version: number }>;
  needsResync: boolean;
  listeners: Set<{ onEvent: (event: unknown) => void }>;
};

describe('ChainRuntime', () => {
  it('adds a venue that registers after the runtime starts and clears its bootstrap failure', async () => {
    vi.useFakeTimers();
    fetchOptionChainMock.mockResolvedValue(makeChain(Date.now(), 100));
    const release = vi.fn(async () => {});
    const acquire = vi.fn(async (venue: string, _request: unknown, listener: {
      onStatus?: (status: { venue: 'gateio'; state: 'connected'; ts: number }) => void;
    }) => {
      if (venue === 'gateio') listener.onStatus?.({ venue: 'gateio', state: 'connected', ts: Date.now() });
      return { release };
    });
    const runtime = new ChainRuntime('test', { ...request(), venues: ['okx', 'gateio'] }, {
      coordinator: { acquire } as never,
    });
    await runtime.ready();
    expect(runtime.getActiveRequest().venues).toEqual(['okx']);
    expect(runtime.getFailedVenues()).toEqual([
      { venue: 'gateio', reason: 'not loaded — failed during bootstrap' },
    ]);

    const events: Array<{ type: string; status?: { venue: string; state: string } }> = [];
    runtime.subscribe({ onEvent: (event) => events.push(event) });
    await runtime.fetchSnapshotData();
    getRegisteredVenuesMock.mockReturnValue(['okx', 'gateio']);
    await vi.advanceTimersByTimeAsync(750);

    expect(acquire.mock.calls.map(([venue]) => venue)).toEqual(['okx', 'gateio']);
    expect(runtime.getActiveRequest().venues).toEqual(['okx', 'gateio']);
    expect(runtime.getFailedVenues()).toEqual([]);
    expect(runtime.getSnapshot()?.request.venues).toEqual(['okx', 'gateio']);
    expect(events).toContainEqual(expect.objectContaining({
      type: 'status', status: expect.objectContaining({ venue: 'gateio', state: 'connected' }),
    }));

    await Promise.all([runtime.ready(), runtime.ready()]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(acquire).toHaveBeenCalledTimes(2);
    await runtime.dispose();
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('coalesces a large burst for one contract without forcing full snapshots', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-26T12:00:00Z'));
    fetchOptionChainMock.mockResolvedValue(makeChain(Date.now(), 100));
    const runtime = new ChainRuntime('test', request(), {
      coordinator: { acquire: vi.fn(async () => ({ release: async () => {} })) } as never,
    });
    await runtime.ready();
    const events: Array<{ type: string }> = [];
    runtime.subscribe({ onEvent: (event) => events.push(event) });
    await runtime.fetchSnapshotData();
    const fetches = fetchOptionChainMock.mock.calls.length;
    const internals = runtime as unknown as ChainRuntimeInternals;
    internals.venueListener.onDelta(Array.from({ length: 6_000 }, (_, index) => ({
      venue: 'okx' as const,
      symbol: 'BTC/USD:BTC-260327-70000-C',
      ts: Date.now() + index,
      quote: { bid: { raw: 0.1, rawCurrency: 'BTC' as const, usd: 100 + index } },
    })));
    expect(internals.pendingBySymbol.size).toBe(1);
    expect(internals.needsResync).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(events.at(-1)?.type).toBe('delta');
    expect(runtime.getSnapshot()?.data.strikes[0]?.call.venues.okx?.bid).toBe(6_099);
    expect(fetchOptionChainMock).toHaveBeenCalledTimes(fetches);
    await runtime.dispose();
  });

  it('still bounds the buffer when a burst contains too many distinct contracts', async () => {
    const runtime = new ChainRuntime('test', request());
    const internals = runtime as unknown as ChainRuntimeInternals;
    internals.listeners.add({ onEvent: () => {} });
    internals.venueListener.onDelta(Array.from({ length: 5_001 }, (_, index) => ({
      venue: 'okx' as const, symbol: `contract-${index}`, ts: Date.now(),
    })));
    expect(internals.pendingBySymbol.size).toBe(0);
    expect(internals.needsResync).toBe(true);
    await runtime.dispose();
  });

  it('acquires all venues in parallel during initialize', async () => {
    getRegisteredVenuesMock.mockReturnValue(['okx', 'deribit', 'binance']);

    let inFlight = 0;
    let maxInFlight = 0;
    const gates = [deferred<void>(), deferred<void>(), deferred<void>()];
    const acquireCalls: string[] = [];

    const coordinator = {
      acquire: vi.fn(async (venueId: string) => {
        acquireCalls.push(venueId);
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        // Block until released — the test asserts on the in-flight count
        // observed once every acquire has been dispatched.
        await gates[acquireCalls.length - 1]!.promise;
        inFlight -= 1;
        return { release: async () => {} };
      }),
    };

    const runtime = new ChainRuntime(
      'test',
      { underlying: 'BTC', expiry: '2026-03-27', venues: ['okx', 'deribit', 'binance'] },
      { coordinator: coordinator as never },
    );

    const readyPromise = runtime.ready();
    // Yield enough microtasks for all three acquire calls to dispatch.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(acquireCalls).toHaveLength(3);
    expect(maxInFlight).toBe(3);

    gates.forEach((g) => g.resolve());
    await readyPromise;
  });

  it('releases handles that resolve after runtime disposal', async () => {
    const acquireGate = deferred<{ release: () => Promise<void> }>();
    const release = vi.fn(async () => {});
    const coordinator = {
      acquire: vi.fn(async () => acquireGate.promise),
    };

    const runtime = new ChainRuntime('test', request(), {
      coordinator: coordinator as never,
    });

    const readyPromise = runtime.ready();
    await Promise.resolve();
    await runtime.dispose();

    acquireGate.resolve({ release });
    await readyPromise;

    expect(release).toHaveBeenCalledTimes(1);
  });

  it('builds the first snapshot without waiting on a stalled venue, then folds it in', async () => {
    vi.useFakeTimers();
    getRegisteredVenuesMock.mockReturnValue(['okx', 'deribit']);
    fetchOptionChainMock.mockResolvedValue(makeChain(1_000, 100));
    const slowVenue = deferred<{ release: () => Promise<void> }>();
    const coordinator = {
      acquire: vi.fn(async (venueId: string) =>
        venueId === 'deribit' ? slowVenue.promise : { release: async () => {} },
      ),
    };
    const runtime = new ChainRuntime(
      'test',
      { underlying: 'BTC', expiry: '2026-03-27', venues: ['okx', 'deribit'] },
      { coordinator: coordinator as never },
    );

    const ready = runtime.ready();
    await vi.advanceTimersByTimeAsync(1_500);
    await ready;
    expect(runtime.getSnapshot()).not.toBeNull();
    const firstSeq = runtime.getSnapshot()!.seq;

    slowVenue.resolve({ release: async () => {} });
    await vi.advanceTimersByTimeAsync(250);

    expect(runtime.getSnapshot()!.seq).toBeGreaterThan(firstSeq);
    await runtime.dispose();
  });

  it('broadcasts a down status when a venue fails after the first snapshot', async () => {
    vi.useFakeTimers();
    getRegisteredVenuesMock.mockReturnValue(['okx', 'deribit']);
    fetchOptionChainMock.mockResolvedValue(makeChain(1_000, 100));
    const slowVenue = deferred<{ release: () => Promise<void> }>();
    const coordinator = {
      acquire: vi.fn(async (venueId: string) =>
        venueId === 'deribit' ? slowVenue.promise : { release: async () => {} },
      ),
    };
    const runtime = new ChainRuntime(
      'test',
      { underlying: 'BTC', expiry: '2026-03-27', venues: ['okx', 'deribit'] },
      { coordinator: coordinator as never },
    );
    const ready = runtime.ready();
    await vi.advanceTimersByTimeAsync(1_500);
    await ready;
    const events: Array<{ type: string; status?: { venue: string; state: string } }> = [];
    runtime.subscribe({ onEvent: (event) => events.push(event as (typeof events)[number]) });

    slowVenue.reject(new Error('subscribe timed out'));
    await vi.advanceTimersByTimeAsync(0);

    expect(runtime.getFailedVenues()).toEqual([{ venue: 'deribit', reason: 'subscribe timed out' }]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'status', status: expect.objectContaining({ venue: 'deribit', state: 'down' }) }),
    );
    await runtime.dispose();
  });

  it('logs instead of rejecting when a handle resolved after dispose fails to release', async () => {
    const acquireGate = deferred<{ release: () => Promise<void> }>();
    const warn = vi.fn();
    const runtime = new ChainRuntime('test', request(), {
      coordinator: { acquire: vi.fn(async () => acquireGate.promise) } as never,
      log: { warn },
    });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    const readyPromise = runtime.ready();
    await Promise.resolve();
    await runtime.dispose();
    acquireGate.resolve({ release: async () => Promise.reject(new Error('socket gone')) });
    await readyPromise;
    await new Promise((resolve) => setTimeout(resolve, 0));

    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.stringContaining('socket gone') }),
      'late venue handle release failed',
    );
  });

  it('keeps the newest snapshot when rebuilds finish out of order', async () => {
    const first = deferred<VenueOptionChain>();
    const second = deferred<VenueOptionChain>();
    fetchOptionChainMock
      .mockImplementationOnce(async () => first.promise)
      .mockImplementationOnce(async () => second.promise);

    const runtime = new ChainRuntime('test', request(), {
      coordinator: { acquire: vi.fn() } as never,
    });
    const internals = runtime as unknown as ChainRuntimeInternals;

    const firstBuild = internals.buildSnapshot();
    const secondBuild = internals.buildSnapshot();

    second.resolve(makeChain(2_000, 200));
    await secondBuild;
    first.resolve(makeChain(1_000, 100));
    await firstBuild;

    expect(runtime.getSnapshot()?.data.strikes[0]?.call.venues.okx?.bid).toBe(200);
  });

  it('rebuilds the projection for each explicit snapshot fetch', async () => {
    fetchOptionChainMock
      .mockResolvedValueOnce(makeChain(1_000, 100))
      .mockResolvedValueOnce(makeChain(2_000, 200));

    const runtime = new ChainRuntime('test', request(), {
      coordinator: { acquire: vi.fn(async () => ({ release: async () => {} })) } as never,
    });
    await runtime.ready();

    const snapshot = await runtime.fetchSnapshotData();

    expect(fetchOptionChainMock).toHaveBeenCalledTimes(2);
    expect(snapshot.strikes[0]?.call.venues.okx?.bid).toBe(200);
    await runtime.dispose();
  });

  it('preserves deltas that arrive while a snapshot rebuild is in flight', async () => {
    const snapshotGate = deferred<VenueOptionChain>();
    fetchOptionChainMock.mockImplementationOnce(async () => snapshotGate.promise);

    const runtime = new ChainRuntime('test', request(), {
      coordinator: { acquire: vi.fn() } as never,
    });
    const internals = runtime as unknown as ChainRuntimeInternals & {
      venueListener: {
        onDelta: (
          deltas: Array<{
            venue: 'okx';
            symbol: string;
            ts: number;
            quote?: { bid?: { raw: number; rawCurrency: 'BTC'; usd: number } };
          }>,
        ) => void;
      };
    };

    internals.listeners.add({ onEvent: () => {} });
    const build = internals.buildSnapshot();
    internals.venueListener.onDelta([
      {
        venue: 'okx',
        symbol: 'BTC/USD:BTC-260327-70000-C',
        ts: 3_000,
        quote: { bid: { raw: 0.2, rawCurrency: 'BTC', usd: 300 } },
      },
    ]);

    expect(internals.pendingBySymbol.size).toBe(1);
    snapshotGate.resolve(makeChain(1_000, 100));
    await build;

    expect(internals.pendingBySymbol.size).toBe(1);
  });

  it('drops deltas while no listeners are attached (idle engines do not re-project)', async () => {
    fetchOptionChainMock.mockResolvedValue(makeChain(1_000, 100));
    const runtime = new ChainRuntime('test', request(), {
      coordinator: { acquire: vi.fn(async () => ({ release: async () => {} })) } as never,
    });
    await runtime.ready();

    const internals = runtime as unknown as ChainRuntimeInternals;
    internals.venueListener.onDelta([
      {
        venue: 'okx',
        symbol: 'BTC/USD:BTC-260327-70000-C',
        ts: 2_000,
        quote: { bid: { raw: 0.2, rawCurrency: 'BTC', usd: 300 } },
      },
    ]);

    expect(internals.pendingBySymbol.size).toBe(0);
    await runtime.dispose();
  });

  it('buffers deltas when a listener is attached and drops them when it detaches', async () => {
    fetchOptionChainMock.mockResolvedValue(makeChain(1_000, 100));
    const runtime = new ChainRuntime('test', request(), {
      coordinator: { acquire: vi.fn(async () => ({ release: async () => {} })) } as never,
    });
    await runtime.ready();

    const internals = runtime as unknown as ChainRuntimeInternals;
    const unsubscribe = runtime.subscribe({ onEvent: () => {} });

    const delta = {
      venue: 'okx' as const,
      symbol: 'BTC/USD:BTC-260327-70000-C',
      ts: 2_000,
      quote: { bid: { raw: 0.2, rawCurrency: 'BTC' as const, usd: 300 } },
    };

    internals.venueListener.onDelta([delta]);
    expect(internals.pendingBySymbol.size).toBe(1);

    unsubscribe();
    expect(internals.pendingBySymbol.size).toBe(0);

    await runtime.dispose();
  });

  it.each([undefined, 250, 500] as const)('batches live deltas with interval %s', async (interval) => {
    const pushIntervalMs = interval ?? 500;
    vi.useFakeTimers();
    fetchOptionChainMock.mockResolvedValue(makeChain(1_000, 100));
    const runtime = new ChainRuntime('test', request(), {
      ...(interval === undefined ? {} : { pushIntervalMs: interval }),
      coordinator: { acquire: vi.fn(async () => ({ release: async () => {} })) } as never,
    });
    await runtime.ready();

    const events: unknown[] = [];
    const internals = runtime as unknown as ChainRuntimeInternals;
    runtime.subscribe({ onEvent: (event) => events.push(event) });
    await Promise.resolve();

    internals.venueListener.onDelta([
      {
        venue: 'okx',
        symbol: 'BTC/USD:BTC-260327-70000-C',
        ts: 2_000,
        quote: { bid: { raw: 0.2, rawCurrency: 'BTC', usd: 300 } },
      },
    ]);

    await vi.advanceTimersByTimeAsync(pushIntervalMs - 1);
    expect(events.filter((event) => (event as { type?: string }).type === 'delta')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(events.filter((event) => (event as { type?: string }).type === 'delta')).toHaveLength(1);

    await runtime.dispose();
    vi.useRealTimers();
  });

  it('serves the live snapshot without rebuilding or broadcasting', async () => {
    fetchOptionChainMock.mockResolvedValue(makeChain(1_000, 100));
    const runtime = new ChainRuntime('test', request(), {
      coordinator: { acquire: vi.fn(async () => ({ release: async () => {} })) } as never,
    });
    await runtime.ready();

    const events: Array<{ type: string }> = [];
    runtime.subscribe({ onEvent: (event) => events.push(event) });
    await runtime.fetchSnapshotData();
    const callsAfterResume = fetchOptionChainMock.mock.calls.length;
    const snapshotsAfterResume = events.filter((event) => event.type === 'snapshot').length;

    const data = await runtime.fetchSnapshotData();

    expect(data).toBe(runtime.getSnapshot()?.data);
    expect(fetchOptionChainMock).toHaveBeenCalledTimes(callsAfterResume);
    expect(events.filter((event) => event.type === 'snapshot')).toHaveLength(snapshotsAfterResume);
    await runtime.dispose();
  });

  it('throttles rebuilds triggered by deltas for unknown contracts', async () => {
    vi.useFakeTimers();
    fetchOptionChainMock.mockResolvedValue(makeChain(1_000, 100));
    const runtime = new ChainRuntime('test', request(), {
      coordinator: { acquire: vi.fn(async () => ({ release: async () => {} })) } as never,
    });
    await runtime.ready();

    const internals = runtime as unknown as ChainRuntimeInternals;
    runtime.subscribe({ onEvent: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    const baseline = fetchOptionChainMock.mock.calls.length;

    const unknown = {
      venue: 'okx' as const,
      symbol: 'BTC/USD:BTC-260327-99999-C',
      ts: 2_000,
      quote: { bid: { raw: 0.2, rawCurrency: 'BTC' as const, usd: 300 } },
    };
    for (let tick = 0; tick < 10; tick += 1) {
      internals.venueListener.onDelta([unknown]);
      await vi.advanceTimersByTimeAsync(500);
    }

    expect(fetchOptionChainMock.mock.calls.length - baseline).toBeLessThanOrEqual(1);
    await runtime.dispose();
  });
});

describe('mergeEnrichedStrikes', () => {
  const row = (strike: number, bestIv: number) => ({
    strike,
    call: { venues: {}, bestIv, bestVenue: null },
    put: { venues: {}, bestIv: null, bestVenue: null },
  });

  it('replaces matching strikes in place', () => {
    const existing = [row(1, 0.1), row(2, 0.2), row(3, 0.3)];
    const merged = mergeEnrichedStrikes(existing, [row(2, 0.25)]);

    expect(merged.map((strike) => strike.call.bestIv)).toEqual([0.1, 0.25, 0.3]);
    expect(merged[0]).toBe(existing[0]);
  });

  it('inserts unseen strikes in order', () => {
    const merged = mergeEnrichedStrikes([row(1, 0.1), row(3, 0.3)], [row(2, 0.2), row(3, 0.35)]);

    expect(merged.map((strike) => strike.strike)).toEqual([1, 2, 3]);
    expect(merged[2]!.call.bestIv).toBe(0.35);
  });
});
