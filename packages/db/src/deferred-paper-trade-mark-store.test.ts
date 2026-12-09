import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeferredPaperTradeMarkStore } from './deferred-paper-trade-mark-store.js';
import type { PaperTradeMarkStore, PersistedPaperTradeMark } from './paper-trade-mark-store.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function row(tradeId: string, iso: string, mark: number | null = 500): PersistedPaperTradeMark {
  return {
    tradeId,
    ts: new Date(iso),
    underlying: 'BTC',
    underlyingPriceUsd: 81_000,
    legs: [
      { expiry: '2026-10-20', strike: 81_500, optionRight: 'put', netQuantity: -12.5, venue: 'deribit', markUsd: mark, bidUsd: 490, askUsd: 510, closeFeeUsd: 1 },
    ],
  };
}

function fakeDelegate(stored: PersistedPaperTradeMark[] = []): PaperTradeMarkStore & { written: PersistedPaperTradeMark[] } {
  const written: PersistedPaperTradeMark[] = [];
  return {
    enabled: true,
    written,
    writeMany: vi.fn(async (rows: PersistedPaperTradeMark[]) => void written.push(...rows)),
    loadForTrade: vi.fn(async (tradeId: string) => stored.filter((r) => r.tradeId === tradeId)),
    dispose: vi.fn(async () => {}),
  };
}

function cachePath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ptm-'));
  dirs.push(dir);
  return join(dir, 'marks.ndjson');
}

const log = { warn: vi.fn() };

describe('DeferredPaperTradeMarkStore', () => {
  it('survives a restart through the local journal without touching the database', async () => {
    const path = cachePath();
    const delegate = fakeDelegate();
    const first = new DeferredPaperTradeMarkStore(delegate, { flushIntervalMs: 0, cachePath: path }, log);
    await first.writeMany([row('trd_1', '2026-10-18T13:00:00Z'), row('trd_1', '2026-10-18T13:10:00Z', null)]);
    expect(delegate.writeMany).not.toHaveBeenCalled();

    const restarted = new DeferredPaperTradeMarkStore(fakeDelegate(), { flushIntervalMs: 0, cachePath: path }, log);
    const loaded = await restarted.loadForTrade('trd_1');
    expect(loaded).toEqual([row('trd_1', '2026-10-18T13:00:00Z'), row('trd_1', '2026-10-18T13:10:00Z', null)]);
  });

  it('merges stored and journaled rows by timestamp and filters by trade', async () => {
    const delegate = fakeDelegate([row('trd_1', '2026-10-18T13:00:00Z', 400), row('trd_2', '2026-10-18T13:00:00Z')]);
    const store = new DeferredPaperTradeMarkStore(delegate, { flushIntervalMs: 0, cachePath: cachePath() }, log);
    await store.writeMany([row('trd_1', '2026-10-18T13:00:00Z', 450), row('trd_1', '2026-10-18T12:50:00Z')]);
    const loaded = await store.loadForTrade('trd_1');
    expect(loaded.map((r) => [r.ts.toISOString(), r.legs[0]!.markUsd])).toEqual([
      ['2026-10-18T12:50:00.000Z', 500],
      ['2026-10-18T13:00:00.000Z', 450],
    ]);
  });

  it('flush writes everything pending once and empties the journal', async () => {
    const path = cachePath();
    const delegate = fakeDelegate();
    const store = new DeferredPaperTradeMarkStore(delegate, { flushIntervalMs: 0, cachePath: path }, log);
    await store.writeMany([row('trd_1', '2026-10-18T13:00:00Z'), row('trd_1', '2026-10-18T13:10:00Z')]);
    await store.flush();
    await store.flush();
    expect(delegate.writeMany).toHaveBeenCalledTimes(1);
    expect(delegate.written).toHaveLength(2);
    expect(existsSync(path) ? readFileSync(path, 'utf8').trim() : '').toBe('');
  });
});
