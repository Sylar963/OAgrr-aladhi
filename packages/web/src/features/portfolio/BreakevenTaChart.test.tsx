import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ExchangePortfolioTrade, PositionLeg, StrategyGroup } from '@oggregator/protocol';
import type { EntryConnectionsPrimitive } from './entry-connections-primitive';
import { afterEach, describe, expect, it, vi } from 'vitest';

const series = {
  setData: vi.fn(),
  createPriceLine: vi.fn((options: { price: number }) => options),
  removePriceLine: vi.fn(),
  applyOptions: vi.fn(),
  attachPrimitive: vi.fn(),
};

const markers = { setMarkers: vi.fn() };
const entryTrades = vi.hoisted(() => ({ trades: [] as ExchangePortfolioTrade[] }));
vi.mock('./hooks/queries', () => ({
  usePortfolioEntryTrades: () => ({ data: entryTrades }),
}));

vi.mock('lightweight-charts', () => ({
  CandlestickSeries: {},
  ColorType: { Solid: 'solid' },
  LineStyle: { Solid: 0, Dotted: 1, Dashed: 2 },
  createChart: () => ({
    addSeries: () => series,
    remove: () => {},
    timeScale: () => ({ fitContent: () => {} }),
    subscribeCrosshairMove: () => {},
    unsubscribeCrosshairMove: () => {},
  }),
  createSeriesMarkers: () => markers,
}));

const SPOT = { BTC: 80_000, ETH: 2_000 } as const;
const fetchJson = vi.fn(async (path: string) => {
  const url = new URL(path, 'http://x');
  const coin = (url.searchParams.get('currency') ?? url.searchParams.get('underlying')) as keyof typeof SPOT;
  const spot = SPOT[coin];
  if (url.pathname === '/expiries') return { expiries: ['2026-10-23', '2026-11-06'] };
  if (url.pathname === '/spot-candles') {
    return { currency: coin, resolution: 3600, count: 1, candles: [{ timestamp: 1, open: spot, high: spot, low: spot, close: spot }] };
  }
  const quote = (mid: number) => ({ venues: { deribit: { mid } }, bestIv: null, bestVenue: null });
  return {
    underlying: coin,
    expiry: url.searchParams.get('expiry'),
    expiryTs: null,
    dte: 15,
    stats: { indexPriceUsd: spot, forwardPriceUsd: null, atmStrike: spot },
    strikes: [0.75, 1, 1.25].map((m) => ({ strike: spot * m, call: quote(spot * 0.02), put: quote(spot * 0.02) })),
    gex: [],
  };
});

vi.mock('@lib/http', () => ({ fetchJson: (path: string) => fetchJson(path) }));
vi.mock('@hooks/useLiveSpotOverlay', () => ({ useLiveSpotOverlay: () => {} }));

const { default: BreakevenTaChart } = await import('./BreakevenTaChart');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  entryTrades.trades = [];
});

function lastCandleClose(): number | undefined {
  const calls = series.setData.mock.calls as unknown as Array<[Array<{ close: number }>]>;
  return calls.at(-1)?.[0][0]?.close;
}

describe('BreakevenTaChart', () => {
  it('draws fill connections and clears them with the Entries toggle', async () => {
    const position: PositionLeg = {
      legId: 'call', source: 'thalex', venueHint: 'thalex', underlying: 'BTC',
      expiry: '2026-11-06', strike: 80_000, optionRight: 'call', size: 2,
      entryPriceUsd: 400, entryIv: 0.5, entryIvSource: 'fill', realizedPnlUsd: 0, entryTs: 500,
    };
    const group: StrategyGroup = {
      groupId: 'call-group', kind: 'naked', underlying: 'BTC', expiry: position.expiry,
      legIds: ['call'], legs: [{ ...position }], netEntryPremiumUsd: 800, debitOrCredit: 'debit',
      maxProfitUsd: null, maxLossUsd: 800, breakEvenSpotsUsd: [80_400],
      grossDebitUsd: 800, grossCreditUsd: 0,
      totals: {
        netDeltaCoin: 0, optionsDeltaCoin: 0, linearDeltaCoin: 0, netGammaUsd: 0,
        netVegaUsd: 0, netThetaUsd: 0, netVannaUsd: 0, netVolgaUsd: 0, unrealizedPnlUsd: 0,
      },
    };
    entryTrades.trades = [100, 1_000].map((timestampMs, i) => ({
      venue: 'thalex', tradeId: String(i), orderId: null, groupId: null,
      instrumentName: 'BTC-C', underlying: 'BTC', expiry: position.expiry, strike: position.strike,
      optionRight: 'call', direction: 'buy', amount: 1, priceUsd: 500 - i * 200,
      feeUsd: null, realizedPnlUsd: null, liquidityRole: null, timestampMs,
      underlyingPriceUsd: 80_000 - i * 1_000,
    }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <BreakevenTaChart underlying="BTC" onUnderlyingChange={() => {}} portfolioUnderlying={null}
          portfolioBreakEvensUsd={[]} positions={[position]} strategies={[group]} venue="thalex" />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(markers.setMarkers.mock.lastCall?.[0]).toHaveLength(2));
    const primitive = series.attachPrimitive.mock.calls[0]![0] as EntryConnectionsPrimitive;
    const views = primitive.paneViews();
    expect(views).toHaveLength(1);
    expect(markers.setMarkers.mock.lastCall?.[0]).toMatchObject([
      { price: 80_000, time: 0 }, { price: 79_000, time: 0 },
    ]);
    const update = vi.spyOn(primitive, 'setConnections');
    fireEvent.click(screen.getByRole('button', { name: /Entries/ }));
    expect(markers.setMarkers.mock.lastCall?.[0]).toEqual([]);
    expect(update).toHaveBeenLastCalledWith([]);
    fireEvent.click(screen.getByRole('button', { name: /Entries/ }));
    expect(update).toHaveBeenLastCalledWith([{
      color: '#60a5fa', points: [{ time: 0, price: 80_000 }, { time: 0, price: 79_000 }],
    }]);
  });

  it('preloads both underlyings so a switch never shows the other coin', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-10-08T08:00:00Z'), toFake: ['Date'] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (underlying: 'BTC' | 'ETH') => (
      <QueryClientProvider client={client}>
        <BreakevenTaChart underlying={underlying} onUnderlyingChange={() => {}} portfolioUnderlying={null} portfolioBreakEvensUsd={[]} />
      </QueryClientProvider>
    );
    const { rerender } = render(view('BTC'));

    await waitFor(() => expect(client.isFetching()).toBe(0));
    await waitFor(() => expect(lastCandleClose()).toBe(80_000));
    const fetchesBeforeSwitch = fetchJson.mock.calls.length;
    expect(fetchJson.mock.calls.some(([p]) => p.includes('/chains?underlying=ETH'))).toBe(true);

    act(() => rerender(view('ETH')));

    expect(lastCandleClose()).toBe(2_000);
    const prices = series.createPriceLine.mock.calls.slice(-4).map(([o]) => o.price);
    expect(Math.max(...prices)).toBeLessThan(5_000);
    expect(fetchJson.mock.calls.length).toBe(fetchesBeforeSwitch);
    vi.useRealTimers();
  });
});
