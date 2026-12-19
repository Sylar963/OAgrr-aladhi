import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { ExposureResponseSchema } from '@oggregator/protocol';
import { exposureSurfaceRoute } from './exposure-surface.js';

const { fetchOptionChain } = vi.hoisted(() => ({ fetchOptionChain: vi.fn() }));
vi.mock('@oggregator/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oggregator/core')>()),
  getAdapter: () => ({ listExpiries: async () => ['2026-12-19', '2026-12-20'], fetchOptionChain }),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
it('coalesces requests, isolates models and rolls the nearest expiry without a DB', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const expiryTs = Date.parse('2026-12-19T08:00:00Z');
  vi.setSystemTime(expiryTs - 5000);
  fetchOptionChain.mockImplementation(async ({ expiry }: { expiry: string }) => ({
    venue: 'deribit',
    underlying: 'BTC',
    expiry,
    asOf: Date.now(),
    contracts: {
      c: {
        venue: 'deribit',
        symbol: 'call',
        exchangeSymbol: 'call',
        strike: 50000,
        right: 'call',
        expiry,
        expiryTs: Date.parse(expiry + 'T08:00:00Z'),
        contractSize: 1,
        greeks: { markIv: 0.6 },
        quote: {
          timestamp: Date.now(),
          indexPriceUsd: 50000,
          underlyingPriceUsd: 50000,
          openInterest: 3,
        },
      },
    },
  }));
  const app = Fastify();
  await app.register(exposureSurfaceRoute);
  try {
    const get = async (model: string) => app.inject('/exposure-surface?model=' + model);
    expect((await get('bad')).statusCode).toBe(400);
    const replies = await Promise.all(Array.from({ length: 10 }, () => get('conventional')));
    const data = ExposureResponseSchema.parse(replies[0]!.json());
    expect(data.positions[0]?.btc).toBe(3);
    expect(data.columns.at(-1)?.cells[40]).toBeNull();
    expect(ExposureResponseSchema.parse((await get('flow')).json()).positions).toEqual([]);
    expect(fetchOptionChain).toHaveBeenCalledTimes(1);
    vi.setSystemTime(expiryTs);
    expect(ExposureResponseSchema.parse((await get('gross')).json()).expiry).toBe('2026-12-20');
    expect(fetchOptionChain).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
});
