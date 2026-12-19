import { ExposureTelemetry } from './exposure-telemetry.js';
import { mkdtemp, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExposureArchive } from '@oggregator/db';
import type { ExposureFrame } from '@oggregator/protocol';
import { expect, it, vi } from 'vitest';
import { exposureReplay } from './exposure-replay.js';

const end = Date.UTC(2026, 11, 19, 8);
const base = end - 1200000 + 10000;
const expiry = '2026-12-19';
function sample(observedAt: number, spot: number): ExposureFrame {
  return {
    underlying: 'BTC',
    venue: 'deribit',
    version: 1,
    expiry,
    observedAt,
    chainAsOf: observedAt,
    candles: [observedAt - 60000, observedAt].map((timestamp) => ({
      timestamp,
      open: spot,
      close: spot,
      low: spot,
      high: spot,
    })),
    contracts: [
      {
        symbol: 'C',
        exchangeSymbol: 'C',
        strike: 50000,
        right: 'call',
        expiryTs: end,
        expiryEstimated: false,
        contractSize: 1,
        quoteTs: observedAt,
        spot,
        forward: spot,
        markIv: 0.6,
        oi: 10,
        book: { dealerContracts: 4, flowContracts: 3, lastOi: 10, lastSnapshotTs: observedAt },
      },
    ],
  };
}
it('replays only known inputs through gaps, restart, backup and daily upload', async () => {
  const root = await mkdtemp(join(tmpdir(), 'exposure-playback-'));
  try {
    let now = end;
    const dir = join(root, 'active');
    const archive = new ExposureArchive(dir, () => now);
    const reads = vi.spyOn(archive, 'readAt');
    const replay = exposureReplay(archive);
    await archive.record(sample(base, 49000));
    await archive.record(sample(base + 1, 99999));
    expect(await replay(base - 1, expiry, 'flow')).toBeNull();
    const first = await replay(base, expiry, 'flow');
    expect(first?.referenceSpot).toBe(49000);
    expect(first?.replay?.candles).toHaveLength(1);
    await archive.record(sample(base + 300000, 50000));
    await archive.record(sample(base + 900000, 50500));
    const second = await replay(base + 300000, expiry, 'flow');
    expect(reads).toHaveBeenCalledTimes(2);
    expect(second?.replay?.history.map((c) => c.time)).toEqual([base]);
    expect(second?.replay?.history[0]?.cells.at(-1)).toBeNull();
    expect(await replay(base + 600000, expiry, 'flow')).toBeNull();
    expect(await replay(end, expiry, 'flow')).toBeNull();
    expect(await replay(base, '2026-12-20', 'flow')).toBeNull();
    const query = vi.fn().mockResolvedValue({});
    await archive.pushDuringDailySync({ query });
    await archive.record(sample(base + 900001, 60000));
    await cp(dir, join(root, 'copy'), { recursive: true });
    const restored = new ExposureArchive(join(root, 'copy'), () => now);
    expect(await restored.timeline()).toHaveLength(3);
    expect(await exposureReplay(restored)(base, expiry, 'flow')).toEqual(first);
    expect(await exposureReplay(restored)(base + 300000, expiry, 'flow')).toEqual(second);
    expect(query).toHaveBeenCalledTimes(1);
    now += 8 * 86400000;
    expect(await restored.timeline()).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('checks numerical derivatives and distinguishes inventory errors from missing data', () => {
  const monitor = new ExposureTelemetry();
  const first = monitor.observe(sample(base, 50000));
  expect(first.issues).toEqual([]);
  expect(first.gammaError).toBeLessThan(0.001);
  expect(first.charmError).toBeLessThan(0.001);
  expect(first.drift).toBeNull();
  const second = monitor.observe(sample(base + 300000, 50100));
  expect(second.drift?.gammaAbsError).toBeCloseTo(0, 5);
  expect(second.drift?.charmAbsError).toBeCloseTo(0, 5);
  const bad = sample(base + 600000, 50000);
  bad.contracts[0]!.book!.dealerContracts = 15;
  expect(monitor.observe(bad).issues).toEqual(['netExceedsGross', 'inventoryExceedsOi']);
  const missing = sample(base + 900000, 50000);
  missing.contracts[0]!.book = null;
  const last = monitor.observe(missing);
  expect(last.flowGamma).toBeNull();
  expect(last.drift).toBeNull();
});

it('scores the earlier IV only with a later matching scope and elapsed hour', () => {
  const monitor = new ExposureTelemetry();
  const first = sample(base - 3600000, 50000);
  monitor.observe(first);
  expect(monitor.observe(sample(base - 300000, 51000)).hourMoveSigma).toBeNull();
  const later = sample(base, 50100);
  later.contracts[0]!.markIv = 0.1;
  expect(monitor.observe(later).hourMoveSigma).toBeCloseTo(0.002 / (0.6 * Math.sqrt(1 / 8760)));
  const other = new ExposureTelemetry();
  other.observe(first);
  expect(other.observe({ ...later, venue: 'okx' }).hourMoveSigma).toBeNull();
});
