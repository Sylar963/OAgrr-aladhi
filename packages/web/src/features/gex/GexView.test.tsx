import { useAllExpiriesGex, useChainQuery } from '@features/chain/queries';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setTestMarket } from '@/test/market-state';
import GexBandsChart from './GexBandsChart';
import GexView from './GexView';

const data = vi.hoisted(() => ({
  stats: { indexPriceUsd: 80_000 as number | null, forwardPriceUsd: 84_000 },
  gex: [
    { strike: 75_000, gexUsdMillions: -2 },
    { strike: 90_000, gexUsdMillions: 3 },
  ],
  gexProfile: [
    { movePct: -0.1, gexUsdMillions: -2 },
    { movePct: 0, gexUsdMillions: 2 },
  ],
}));

vi.mock('@components/ui', () => ({
  AssetPickerButton: () => null,
  VenuePickerButton: () => null,
  EmptyState: () => null,
  Spinner: () => null,
}));
vi.mock('@hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@features/chain/queries', () => ({
  useExpiries: () => ({ data: { expiries: ['2026-11-06'] } }),
  useChainQuery: vi.fn(() => ({ data, isLoading: false })),
  useAllExpiriesGex: vi.fn(() => ({
    data: {
      ...data,
      gex: [
        { strike: 75_000, gexUsdMillions: -2 },
        { strike: 90_000, gexUsdMillions: 3 },
      ],
      spotPrice: 82_000,
    },
    isLoading: false,
  })),
}));
vi.mock('./GexBandsChart', () => ({
  default: vi.fn((_props: ComponentProps<typeof GexBandsChart>) => null),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  data.stats.indexPriceUsd = 80_000;
  data.gex = [
    { strike: 75_000, gexUsdMillions: -2 },
    { strike: 90_000, gexUsdMillions: 3 },
  ];
});

function mount(underlying = 'BTC') {
  setTestMarket({ underlying });
  render(<GexView />);
}

describe('GexView spot reference', () => {
  it('anchors the displayed flip and chart to index rather than the expiry forward', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: /NOV/ }));
    expect(screen.getByText('76,000')).toBeDefined();
    expect(vi.mocked(GexBandsChart).mock.lastCall?.[0].spotPrice).toBe(80_000);
  });

  it('falls back to the forward when the index is unavailable', () => {
    data.stats.indexPriceUsd = null;
    mount();
    fireEvent.click(screen.getByRole('button', { name: /NOV/ }));
    expect(screen.getByText('79,800')).toBeDefined();
    expect(vi.mocked(GexBandsChart).mock.lastCall?.[0].spotPrice).toBe(84_000);
  });

  it('defaults to all expiries so a zero-OI near expiry does not hide the rest of the market', () => {
    data.gex = [];
    mount('HYPE');
    expect(screen.getByRole('button', { name: /ALL/ }).getAttribute('data-active')).toBe('true');
    expect(useAllExpiriesGex).toHaveBeenLastCalledWith('HYPE', expect.any(Array), {
      enabled: true,
    });
    expect(screen.getByText('77,900')).toBeDefined();
    expect(vi.mocked(GexBandsChart).mock.lastCall?.[0].spotPrice).toBe(82_000);
    expect(vi.mocked(GexBandsChart).mock.lastCall?.[0].gex).toHaveLength(2);
  });

  it('keeps a selected expiry and refreshes its GEX as quotes and open interest arrive', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: /NOV/ }));
    expect(useChainQuery).toHaveBeenLastCalledWith('BTC', '2026-11-06', expect.any(Array), {
      enabled: true,
      refetchInterval: 15_000,
    });
    expect(useAllExpiriesGex).toHaveBeenLastCalledWith('BTC', expect.any(Array), {
      enabled: false,
    });
  });

  it('explains a scope with no nonzero GEX while preserving its price chart', () => {
    data.gex = [];
    mount();
    fireEvent.click(screen.getByRole('button', { name: /NOV/ }));
    expect(screen.getByRole('status').textContent).toContain('No nonzero GEX for this scope');
    expect(vi.mocked(GexBandsChart).mock.lastCall?.[0].currency).toBe('BTC');
    expect(vi.mocked(GexBandsChart).mock.lastCall?.[0].spotPrice).toBe(80_000);
  });
});
