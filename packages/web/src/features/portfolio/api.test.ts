import { afterEach, describe, expect, it, vi } from 'vitest';

import { connectVenue, fetchPositions } from './api';

describe('portfolio venue connections API', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parses a successful venue connection response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ venue: 'thalex', configured: true, connected: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    await expect(
      connectVenue('thalex', { kid: 'kid', privateKeyPem: 'private-key' }, 'token'),
    ).resolves.toEqual({ venue: 'thalex', configured: true, connected: true });
  });

  it('preserves fill provenance and execution time when parsing venue positions', async () => {
    const entryTs = Date.parse('2026-11-14T03:54:09.522Z');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            accountId: 'alice',
            source: 'paradex',
            positions: [
              {
                legId: 'paradex|BTC|2026-12-25|70000|put',
                underlying: 'BTC',
                expiry: '2026-12-25',
                strike: 70_000,
                optionRight: 'put',
                size: -0.01,
                entryPriceUsd: 5_060,
                entryIv: 0.36,
                entryIvSource: 'fill',
                entryUnderlyingUsd: 66_925.5,
                entryTs,
                venueHint: 'paradex',
                source: 'paradex',
              },
            ],
          }),
        ),
      ),
    );

    const response = await fetchPositions('paradex', 'BTC');
    expect(response.positions[0]).toMatchObject({
      entryIvSource: 'fill',
      entryUnderlyingUsd: 66_925.5,
      entryTs,
    });
  });
});
