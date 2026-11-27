import { describe, expect, it, vi } from 'vitest';
import type {
  OptionVenueAdapter,
  StreamHandlers,
  VenueCapabilities,
} from '../feeds/shared/types.js';
import { VenueSubscriptionCoordinator } from './subscription-coordinator.js';
import type { ChainRequest, VenueDelta, VenueOptionChain, VenueStatus } from './types.js';
import type { VenueId } from '../types/common.js';

class MockAdapter implements OptionVenueAdapter {
  readonly venue: VenueId = 'deribit';
  readonly capabilities: VenueCapabilities = {
    optionChain: true,
    greeks: true,
    websocket: true,
  };

  subscribeCalls = 0;
  unsubscribeCalls = 0;
  handlers: StreamHandlers[] = [];

  async loadMarkets(): Promise<void> {}

  async listUnderlyings(): Promise<string[]> {
    return [];
  }

  async listExpiries(): Promise<string[]> {
    return [];
  }

  async fetchOptionChain(_request: ChainRequest): Promise<VenueOptionChain> {
    return {
      venue: this.venue,
      underlying: 'BTC',
      expiry: '2026-01-01',
      asOf: Date.now(),
      contracts: {},
    };
  }

  async subscribe(_request: ChainRequest, handlers: StreamHandlers): Promise<() => Promise<void>> {
    this.subscribeCalls += 1;
    this.handlers.push(handlers);

    return async () => {
      this.unsubscribeCalls += 1;
    };
  }
}

function createCoordinator(adapter: MockAdapter): VenueSubscriptionCoordinator {
  return new VenueSubscriptionCoordinator({
    getAdapter: () => adapter,
  });
}

describe('VenueSubscriptionCoordinator', () => {
  it('replays transport and scoped exchange health when a listener joins an existing request', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const request = { underlying: 'BTC', expiry: '2026-01-01' };
    const firstStatus = vi.fn();
    const first = await coordinator.acquire('deribit', request, { onStatus: firstStatus });
    const transport: VenueStatus = { venue: 'deribit', state: 'connected', ts: 100 };
    const health: VenueStatus = {
      venue: 'deribit',
      state: 'degraded',
      ts: 110,
      message: 'public status locked: sol_eth',
      health: {
        code: 'index-lock',
        scope: 'indices',
        affectedIndices: ['sol_eth'],
        exchangeState: 'degraded',
      },
    };
    adapter.handlers[0]?.onStatus(transport);
    adapter.handlers[0]?.onStatus(health);
    const onStatus = vi.fn();
    const second = await coordinator.acquire('deribit', request, { onStatus });
    expect(onStatus.mock.calls.map(([status]) => status)).toEqual([transport, health]);
    expect(firstStatus).toHaveBeenCalledTimes(2);
    expect(adapter.subscribeCalls).toBe(1);
    await first.release();
    await second.release();
  });

  it('replays the latest transport and health independently without retaining a cleared lock', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const request = { underlying: 'BTC', expiry: '2026-01-01' };
    const first = await coordinator.acquire('deribit', request);
    const handler = adapter.handlers[0];
    handler?.onStatus({ venue: 'deribit', state: 'connected', ts: 100 });
    handler?.onStatus({ venue: 'deribit', state: 'degraded', ts: 110, message: 'index locked' });
    const transport: VenueStatus = { venue: 'deribit', state: 'down', ts: 120, message: 'closed' };
    const health: VenueStatus = {
      venue: 'deribit',
      state: 'connected',
      ts: 130,
      message: 'platform healthy',
    };
    handler?.onStatus(transport);
    handler?.onStatus(health);
    const onStatus = vi.fn();
    const second = await coordinator.acquire('deribit', request, { onStatus });
    expect(onStatus.mock.calls.map(([status]) => status)).toEqual([transport, health]);
    await first.release();
    await second.release();
  });

  it('replays an unsupported-request status only to another listener on that request', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const status: VenueStatus = {
      venue: 'deribit',
      state: 'down',
      ts: 100,
      message: 'no instruments for request',
    };
    adapter.subscribe = vi.fn(async (_request: ChainRequest, handlers: StreamHandlers) => {
      handlers.onStatus(status);
      return async () => {};
    });
    const first = await coordinator.acquire('deribit', { underlying: 'BTC', expiry: '2026-01-01' });
    const onStatus = vi.fn();
    const second = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-01-01' },
      { onStatus },
    );
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(status);
    await first.release();
    await second.release();
  });

  it('reuses one upstream subscription for duplicate venue interests', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const request: ChainRequest = { underlying: 'BTC', expiry: '2026-01-01' };

    const first = await coordinator.acquire('deribit', request);
    const second = await coordinator.acquire('deribit', request);

    expect(adapter.subscribeCalls).toBe(1);

    await first.release();
    expect(adapter.unsubscribeCalls).toBe(0);

    await second.release();
    expect(adapter.unsubscribeCalls).toBe(1);
  });

  it('reuses shared delta routing while releasing each request independently', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);

    const jan = await coordinator.acquire('deribit', { underlying: 'BTC', expiry: '2026-01-01' });
    const feb = await coordinator.acquire('deribit', { underlying: 'BTC', expiry: '2026-02-01' });

    expect(adapter.subscribeCalls).toBe(2);
    expect(adapter.handlers[0]?.onDelta).toBe(adapter.handlers[1]?.onDelta);

    await jan.release();
    expect(adapter.unsubscribeCalls).toBe(1);

    await feb.release();
    expect(adapter.unsubscribeCalls).toBe(2);
  });

  it('routes deltas only to listeners for the matching underlying and expiry', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const onJanDelta = vi.fn<(deltas: VenueDelta[]) => void>();
    const onFebDelta = vi.fn<(deltas: VenueDelta[]) => void>();

    const jan = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-01-01' },
      { onDelta: onJanDelta },
    );
    const feb = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-02-01' },
      { onDelta: onFebDelta },
    );

    const handler = adapter.handlers[0];
    expect(handler).toBeDefined();

    handler?.onDelta([
      { venue: 'deribit', symbol: 'BTC/USD:BTC-260101-100-C', ts: 1 },
      { venue: 'deribit', symbol: 'BTC/USD:BTC-260201-100-C', ts: 2 },
    ]);

    expect(onJanDelta).toHaveBeenCalledWith([
      { venue: 'deribit', symbol: 'BTC/USD:BTC-260101-100-C', ts: 1 },
    ]);
    expect(onFebDelta).toHaveBeenCalledWith([
      { venue: 'deribit', symbol: 'BTC/USD:BTC-260201-100-C', ts: 2 },
    ]);

    await jan.release();
    await feb.release();
  });

  it('routes alias-family deltas to the matching alias request only', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const baseDelta = vi.fn<(deltas: VenueDelta[]) => void>();
    const aliasDelta = vi.fn<(deltas: VenueDelta[]) => void>();

    const base = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-01-01' },
      { onDelta: baseDelta },
    );
    const alias = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC_USDC', expiry: '2026-01-01' },
      { onDelta: aliasDelta },
    );

    adapter.handlers[0]?.onDelta([
      { venue: 'deribit', symbol: 'BTC/USD:USDC-260101-100-C', ts: 1 },
      { venue: 'deribit', symbol: 'BTC/USD:BTC-260101-100-C', ts: 2 },
    ]);

    expect(aliasDelta).toHaveBeenCalledWith([
      { venue: 'deribit', symbol: 'BTC/USD:USDC-260101-100-C', ts: 1 },
    ]);
    expect(baseDelta).toHaveBeenCalledWith([
      { venue: 'deribit', symbol: 'BTC/USD:BTC-260101-100-C', ts: 2 },
    ]);

    await base.release();
    await alias.release();
  });

  it('lets a base request consume alias-family deltas when no specific alias request exists', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const onDelta = vi.fn<(deltas: VenueDelta[]) => void>();

    const handle = await coordinator.acquire(
      'deribit',
      { underlying: 'AVAX', expiry: '2026-01-01' },
      { onDelta },
    );

    adapter.handlers[0]?.onDelta([
      { venue: 'deribit', symbol: 'AVAX/USD:USDC-260101-10-C', ts: 1 },
    ]);

    expect(onDelta).toHaveBeenCalledWith([
      { venue: 'deribit', symbol: 'AVAX/USD:USDC-260101-10-C', ts: 1 },
    ]);

    await handle.release();
  });

  it('broadcasts venue status to all active listeners on the venue', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const firstStatus = vi.fn<(status: VenueStatus) => void>();
    const secondStatus = vi.fn<(status: VenueStatus) => void>();

    const first = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-01-01' },
      { onStatus: firstStatus },
    );
    const second = await coordinator.acquire(
      'deribit',
      { underlying: 'ETH', expiry: '2026-01-01' },
      { onStatus: secondStatus },
    );

    const status: VenueStatus = {
      venue: 'deribit',
      state: 'reconnecting',
      ts: 123,
      message: 'transport closed',
    };

    adapter.handlers[0]?.onStatus(status);

    expect(firstStatus).toHaveBeenCalledWith(status);
    expect(secondStatus).toHaveBeenCalledWith(status);

    await first.release();
    await second.release();
  });

  it('keeps request-scoped unsupported-request status on the matching request only', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const firstStatus = vi.fn<(status: VenueStatus) => void>();
    const secondStatus = vi.fn<(status: VenueStatus) => void>();

    adapter.subscribe = vi
      .fn<(request: ChainRequest, handlers: StreamHandlers) => Promise<() => Promise<void>>>()
      .mockImplementation(async (request, handlers) => {
        adapter.subscribeCalls += 1;
        adapter.handlers.push(handlers);

        if (request.expiry === '2026-02-01') {
          handlers.onStatus({
            venue: 'deribit',
            state: 'down',
            ts: 456,
            message: 'no instruments for request',
          });
        }

        return async () => {
          adapter.unsubscribeCalls += 1;
        };
      });

    const first = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-01-01' },
      { onStatus: firstStatus },
    );
    const second = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-02-01' },
      { onStatus: secondStatus },
    );

    expect(firstStatus).not.toHaveBeenCalledWith({
      venue: 'deribit',
      state: 'down',
      ts: 456,
      message: 'no instruments for request',
    });
    expect(secondStatus).toHaveBeenCalledWith({
      venue: 'deribit',
      state: 'down',
      ts: 456,
      message: 'no instruments for request',
    });

    await first.release();
    await second.release();
  });

  it('delivers each delta once when several requests share a venue', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const btcDeltas = vi.fn<(deltas: VenueDelta[]) => void>();
    const ethDeltas = vi.fn<(deltas: VenueDelta[]) => void>();

    const first = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-01-01' },
      { onDelta: btcDeltas },
    );
    const second = await coordinator.acquire(
      'deribit',
      { underlying: 'ETH', expiry: '2026-01-01' },
      { onDelta: ethDeltas },
    );

    // Mirror SdkBaseAdapter: fan out once per distinct registered handler object.
    const delta: VenueDelta = {
      venue: 'deribit',
      symbol: 'BTC/USD:BTC-260101-70000-C',
      ts: 1,
    } as VenueDelta;
    for (const handlers of new Set(adapter.handlers)) handlers.onDelta([delta]);

    expect(new Set(adapter.handlers).size).toBe(1);
    expect(btcDeltas).toHaveBeenCalledTimes(1);
    expect(ethDeltas).not.toHaveBeenCalled();

    await first.release();
    await second.release();
  });

  it('keeps notifying other listeners when one listener throws', async () => {
    const adapter = new MockAdapter();
    const coordinator = createCoordinator(adapter);
    const healthyDelta = vi.fn<(deltas: VenueDelta[]) => void>();
    const healthyStatus = vi.fn<(status: VenueStatus) => void>();

    const first = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-01-01' },
      {
        onDelta: () => {
          throw new Error('boom');
        },
        onStatus: () => {
          throw new Error('boom');
        },
      },
    );
    const second = await coordinator.acquire(
      'deribit',
      { underlying: 'BTC', expiry: '2026-01-01' },
      { onDelta: healthyDelta, onStatus: healthyStatus },
    );

    adapter.handlers[0]?.onDelta([{ venue: 'deribit', symbol: 'BTC/USD:BTC-260101-100-C', ts: 1 }]);
    adapter.handlers[0]?.onStatus({ venue: 'deribit', state: 'connected', ts: 2 });

    expect(healthyDelta).toHaveBeenCalledWith([
      { venue: 'deribit', symbol: 'BTC/USD:BTC-260101-100-C', ts: 1 },
    ]);
    expect(healthyStatus).toHaveBeenCalledWith({ venue: 'deribit', state: 'connected', ts: 2 });

    await first.release();
    await second.release();
  });
});
