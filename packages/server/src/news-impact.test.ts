import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NewsDeliveryJournal, PerpTickerRuntime } from '@oggregator/core';
import { NoopNewsStore } from '@oggregator/db';
import { ImpactResponseSchema } from '@oggregator/protocol';
import { it, expect, vi } from 'vitest';
import { NewsImpact } from './news-impact.js';
import { NewsRelevanceEngine } from './news-relevance.js';
it('records live events locally and retries a failed batch across restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'impact-'));
  vi.stubEnv('NEWS_CACHE_PATH', join(dir, 'test'));
  vi.useFakeTimers();
  const recorder = new NewsImpact(),
    restored = new NewsImpact();
  try {
    const journal = new NewsDeliveryJournal({
      read: () => [],
      append: () => {},
      replace: () => {},
    });
    const feed = new PerpTickerRuntime();
    vi.spyOn(feed, 'getSnapshot').mockImplementation(async () => ({
      fetchedAt: Date.now(),
      tickers: new Map([['BTCUSDT', { symbol: 'BTCUSDT', lastPrice: 100, change24hPct: 0 }]]),
    }));
    const ranking = new NewsRelevanceEngine({
      pins: () => [],
      pinsVersion: () => 0,
      history: () => [],
    });
    recorder.start(feed, journal, ranking);
    await vi.advanceTimersByTimeAsync(1000);
    const item = {
      id: 'a',
      text: 'Quantum BTC',
      timestamp: Date.now(),
      ruleTag: null,
      url: '',
      source: 'test',
      handle: null,
      classification: 'unclassified' as const,
      upstreamCreatedAt: null,
    };
    journal.record([{ ...item, id: 'old' }], { backfill: true });
    journal.record([item]);
    await vi.advanceTimersByTimeAsync(2000);
    const report = ImpactResponseSchema.parse(recorder.report());
    expect(report.events).toHaveLength(1);
    expect(report.selected?.samples[1]).toEqual({ BTC: 0 });
    const writeImpact = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    const store = Object.assign(new NoopNewsStore(), { writeImpact });
    expect(writeImpact).not.toHaveBeenCalled();
    await expect(recorder.flush(store)).rejects.toThrow('offline');
    recorder.stop();
    vi.advanceTimersByTime(3 * 86400000);
    restored.start(feed, journal, ranking);
    await restored.flush(store);
    expect(writeImpact.mock.calls[1]?.[0]).toHaveLength(1);
  } finally {
    recorder.stop();
    restored.stop();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  }
});
