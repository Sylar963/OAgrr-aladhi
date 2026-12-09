import {
  DeferredPaperTradeMarkStore,
  NoopPaperTradeMarkStore,
  type PaperTradeMarkStore,
  PostgresPaperTradeMarkStore,
} from '@oggregator/db';
import type { PaperTradeDetailDto } from '@oggregator/protocol';
import type { FastifyBaseLogger } from 'fastify';
import { PaperTradeFollower } from './paper-trade-follower.js';
import { paperEvents } from './routes/paper/events.js';
import { getTradeDetailOrThrow } from './routes/paper/workspace.js';
import { paperTradingStore, quoteProvider } from './trading-services.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const BOOT_LOAD_LIMIT = 500;

function flushIntervalMs(): number {
  const raw = process.env['PAPER_TRADE_MARKS_DB_FLUSH_INTERVAL_MS'];
  if (raw == null || raw.trim() === '') return DAY_MS;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error('PAPER_TRADE_MARKS_DB_FLUSH_INTERVAL_MS must be a non-negative integer');
  }
  return parsed;
}

const databaseUrl = process.env['DATABASE_URL'];

export const paperTradeMarkStore: PaperTradeMarkStore = databaseUrl
  ? new DeferredPaperTradeMarkStore(
      PostgresPaperTradeMarkStore.fromConnectionString(databaseUrl),
      {
        flushIntervalMs: flushIntervalMs(),
        cachePath: process.env['PAPER_TRADE_MARKS_CACHE_PATH'] ?? '.cache/paper-trade-marks.ndjson',
      },
      console,
    )
  : new NoopPaperTradeMarkStore();

let follower: PaperTradeFollower | null = null;

async function loadOpenTradeDetails(): Promise<PaperTradeDetailDto[]> {
  const trades = await paperTradingStore.listOpenTrades(BOOT_LOAD_LIMIT);
  const details: PaperTradeDetailDto[] = [];
  for (const trade of trades) {
    details.push(await getTradeDetailOrThrow(trade.id, trade.accountId));
  }
  return details;
}

export function startPaperTradeFollower(
  log: FastifyBaseLogger,
  underlyingPrice: (underlying: string) => number | null,
): void {
  if (!paperTradingStore.enabled || follower != null) return;
  follower = new PaperTradeFollower({
    store: paperTradeMarkStore,
    quotes: quoteProvider,
    underlyingPrice,
    loadOpenTrades: loadOpenTradeDetails,
    subscribe: (listener) =>
      paperEvents.subscribe((_accountId, msg) => {
        if (msg.type === 'trade') listener(msg.trade);
      }),
    log,
  });
  void follower.start();
}

export function disposePaperTradeFollower(): void {
  follower?.dispose();
  follower = null;
}
