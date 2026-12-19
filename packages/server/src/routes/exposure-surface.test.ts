import { ExposureSource } from '../exposure-source.js';
import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { ExposureResponseSchema } from '@oggregator/protocol';
import { exposureSurfaceRoute } from './exposure-surface.js';

const { fetchOptionChain } = vi.hoisted(() => ({ fetchOptionChain: vi.fn() }));
vi.mock('@oggregator/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oggregator/core')>()),
  getAdapter: (venue: string) => ({
    listExpiries: async () =>
      ['deribit', 'okx', 'bybit'].includes(venue) ? ['2026-12-19', '2026-12-20'] : [],
    fetchOptionChain: (req: unknown) => fetchOptionChain(req, venue),
  }),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
it('coalesces requests, isolates models and rolls the nearest expiry without a DB', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const expiryTs = Date.parse('2026-12-19T08:00:00Z');
  vi.setSystemTime(expiryTs - 5000);
  fetchOptionChain.mockImplementation(async ({ expiry }: { expiry: string }, venue: string) => {
    if (venue === 'bybit') throw new Error('offline');
    const chain = {
      venue,
      underlying: 'BTC',
      expiry,
      asOf: Date.now(),
      contracts: {
        c: {
          venue,
          symbol: 'call',
          exchangeSymbol: 'call',
          strike: 50000,
          right: 'call',
          expiry,
          expiryTs: Date.parse(expiry + 'T08:00:00Z'),
          contractSize: venue === 'okx' ? 0.01 : 1,
          greeks: { markIv: 0.6 },
          quote: {
            timestamp: Date.now(),
            indexPriceUsd: 50000,
            underlyingPriceUsd: 50000,
            openInterest: venue === 'okx' ? 100 : 3,
          },
        },
      },
    };
    if (venue !== 'okx') return chain;
    const c = chain.contracts.c;
    const empty = {
      ...c,
      symbol: 'put',
      exchangeSymbol: 'put',
      right: 'put',
      greeks: { markIv: null },
      quote: { timestamp: 0, indexPriceUsd: null, underlyingPriceUsd: null, openInterest: null },
    };
    return { ...chain, contracts: { c, empty } };
  });
  const trades = vi.fn(() => []);
  const source = new ExposureSource(trades);
  const app = Fastify();
  await app.register(exposureSurfaceRoute, { source });
  try {
    const get = async (model: string) => app.inject('/exposure-surface?model=' + model);
    expect((await get('bad')).statusCode).toBe(400);
    const replies = await Promise.all(Array.from({ length: 10 }, () => get('conventional')));
    const data = ExposureResponseSchema.parse(replies[0]!.json());
    expect(data.positions[0]?.btc).toBe(4);
    expect(data.coverage?.find((c) => c.venue === 'okx')).toMatchObject({
      total: 2, usable: 1, stale: 1, status: 'included',
    });
    expect(data.coverage?.filter((c) => c.status === 'included').map((c) => c.venue)).toEqual([
      'deribit',
      'okx',
    ]);
    expect(data.coverage?.find((c) => c.venue === 'bybit')?.status).toBe('unavailable');
    expect((await source.snapshot('all', data.expiry)).contracts).toHaveLength(2);
    expect(trades).toHaveBeenCalledTimes(1);
    expect(data.columns.at(-1)?.cells[40]).toBeNull();
    expect(ExposureResponseSchema.parse((await get('flow')).json()).positions).toEqual([]);
    expect(fetchOptionChain).toHaveBeenCalledTimes(3);
    const okx = await app.inject('/exposure-surface?venues=okx&model=gross');
    expect(ExposureResponseSchema.parse(okx.json()).positions[0]?.btc).toBe(1);
    vi.setSystemTime(expiryTs);
    expect(ExposureResponseSchema.parse((await get('gross')).json()).expiry).toBe('2026-12-20');
    expect(fetchOptionChain).toHaveBeenCalledTimes(7);
  } finally {
    await app.close();
  }
});
