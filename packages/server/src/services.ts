import { ExposureSource } from './exposure-source.js';
import { ExposureRecorder } from './exposure-recorder.js';
import { NewsImpact } from './news-impact.js';
import {
  BlockTradeRuntime,
  FlowOiRecorder,
  logger,
  buildIvSurfaceGrid,
  computeVenueSurfaceRows,
  DvolService,
  feedLogger,
  getAdapter,
  getAllAdapters,
  IndexPriceRuntime,
  InstrumentCandleService,
  IvHistoryService,
  interpBasisToTenor,
  MarkHistoryBuffer,
  VolHeatmapRuntime,
  OrderBookRuntime,
  PublicDepthRuntime,
  type RegimeInputs,
  type RegimePersistence,
  RegimeService,
  createWorkerHmmFitter,
  SpotCandleService,
  type SpotCandleCurrency,
  PerpCandleRuntime,
  AggregatedSpotRuntime,
  PerpTickerRuntime,
  SpotRuntime,
  TradeRuntime,
  type VenueId,
} from '@oggregator/core';
import { isSpotCandleUnderlying } from '@oggregator/protocol';
import {
  DEFAULT_IV_HISTORY_SIZE_WARN_BYTES,
  type BreakEvenSnapshotStore,
  type DealerBookStore,
  type GexWallSnapshotStore,
  type IvHistoryStorageStats,
  type IvHistoryStore,
  type LeadsStore,
  type NewsStore,
  MergedTradeStore,
  FlowOiWorkerStore,
  readOiWindow,
  NoopBreakEvenSnapshotStore,
  NoopDealerBookStore,
  NoopGexWallSnapshotStore,
  NoopIvHistoryStore,
  NoopLeadsStore,
  NoopNewsStore,
  NoopOiSnapshotStore,
  NoopRegimeStore,
  NoopVenueIvHistoryStore,
  type OiSnapshotStore,
  PostgresBreakEvenSnapshotStore,
  PostgresDealerBookStore,
  PostgresGexWallSnapshotStore,
  PostgresIvHistoryStore,
  PostgresLeadsStore,
  PostgresNewsStore,
  PostgresOiSnapshotStore,
  PostgresRegimeStore,
  PostgresShortStraddleSnapshotStore,
  PostgresTradeStore,
  PostgresVenueIvHistoryStore,
  type RegimeStore,
  type ShortStraddleSnapshotStore,
  SqliteTradeStore,
  type TradeHistoryReader,
  type VenueIvHistoryStore,
  VolHeatmapHistoryStore,
} from '@oggregator/db';
import type { FastifyBaseLogger } from 'fastify';
import { registerBookLookup } from './dealer-book-lookup.js';
import { DealerBookService } from './dealer-book-service.js';
import { FlowEvidenceService } from './flow-evidence-service.js';
import {
  DealerFlowTape,
  type IntervalFlow,
  type IntervalFlowLookup,
  tapeTradeFromEvent,
} from './dealer-flow-tape.js';
import {
  BREAK_EVEN_EXPIRY_GRACE_MS,
  BreakEvenService,
  smileFromVenueChain,
} from './break-even-service.js';
import {
  DeferredBreakEvenSnapshotStore,
  DeferredDealerBookStore,
  DeferredGexWallSnapshotStore,
  DeferredIvHistoryStore,
  DeferredOiSnapshotStore,
  DeferredRegimeStore,
  DeferredShortStraddleSnapshotStore,
} from '@oggregator/db';
import { getAllExpiriesGex } from './gex-all-expiries.js';
import { listPublicUnderlyings } from './public-underlyings.js';
import { GEX_WALL_RETENTION_MS, GexWallHistoryService } from './gex-wall-history-service.js';
import { IvBaselineHistory, VenueIvBaselineHistory } from './iv-baseline-history.js';
import { VenueIvHistoryCollector } from './venue-iv-history-collector.js';
import { createVolRichnessSource } from './vol-richness-source.js';
import { createNewsDeliveryJournal } from './news-delivery-store.js';
import { NewsArchive } from './news-archive.js';
import { NewsPinStore } from './news-pins.js';
import { NewsRelevanceEngine } from './news-relevance.js';
import { createNewsRuntimeFromEnv, type NewsRuntime } from './news-service.js';
import { disposePaperTradeFollower, startPaperTradeFollower } from './paper-trade-follow-services.js';
import { disposeSettlementJob, startSettlementJob } from './settlement-service.js';
import { ShortStraddleSnapshotService } from './short-straddle-snapshot-service.js';

export const dvolService = new DvolService();
export const publicDepthRuntime = new PublicDepthRuntime();
// ORDER_BOOK=0 disables on-demand Thalex L2 books (/api/liquidity). The worker and its socket only
// start on the first request.
export const orderBookRuntime = process.env['ORDER_BOOK'] === '0' ? null : new OrderBookRuntime();
export const spotService = new SpotRuntime();
export const perpTickerService = new PerpTickerRuntime({ maxAgeMs: 750 });
export const perpCandleService = new PerpCandleRuntime();
export const spotCandleService = new SpotCandleService();
export const aggregatedSpotRuntime = new AggregatedSpotRuntime();
// Rolling mark + trade buffer for venues with no REST mark-history endpoint
// (Derive). Fed by every adapter's quote recorder and by TradeRuntime, queried
// by the instrument-candles service when the chart panel asks for history.
export const markHistoryBuffer = new MarkHistoryBuffer();
export const instrumentCandleService = new InstrumentCandleService({ markHistoryBuffer });
export const flowService = new TradeRuntime();
export const blockFlowService = new BlockTradeRuntime();
// Third-tier fallback for `referencePriceUsd` lookups (after trade.indexPrice
// and Binance USDT SpotRuntime). Sourced from Gate.io's `/options/underlyings`
// REST poll (covers XTI/CL crude) and Coincall's bsInfo WS channel (covers
// MNT/LIT/KAS — Coincall-listed altcoins with no Binance USDT spot pair).
export const indexPriceService = new IndexPriceRuntime();
export let newsService: NewsRuntime | null = null;
const FLOW_ALWAYS_ON_UNDERLYINGS = ['BTC', 'ETH', 'SOL'] as const;
const databaseUrl = process.env['DATABASE_URL'];
const DAY_MS = 24 * 60 * 60 * 1000;
const marketDataDbFlushIntervalMs = parseNonNegativeMs(
  process.env['MARKET_DATA_DB_FLUSH_INTERVAL_MS'],
  DAY_MS,
  'MARKET_DATA_DB_FLUSH_INTERVAL_MS',
);
export const exposureSource = new ExposureSource(() => flowService.getTrades('BTC'));
export const exposureRecorder = process.env['BTC_EXPOSURE_RECORD'] === '1'
  ? new ExposureRecorder(async () => (await aggregatedSpotRuntime.getCandles('BTC', 60, 65)).candles, exposureSource)
  : null;
export const volHeatmapRuntime = process.env['VOL_HEATMAP'] === '0' ? null : new VolHeatmapRuntime({
  history: new VolHeatmapHistoryStore({
    afterDailySync: async (pool) => { await exposureRecorder?.archive.pushDuringDailySync(pool); },
    cachePath: process.env['VOL_HEATMAP_CACHE_PATH'] ?? '.cache/vol-heatmap.ndjson',
    connectionString: databaseUrl,
    flushIntervalMs: marketDataDbFlushIntervalMs,
  }, feedLogger('vol-heatmap-store')),
});
const dealerBookDbFlushIntervalMs = parseNonNegativeMs(
  process.env['DEALER_BOOK_DB_FLUSH_INTERVAL_MS'],
  marketDataDbFlushIntervalMs,
  'DEALER_BOOK_DB_FLUSH_INTERVAL_MS',
);
const ivHistoryDbFlushIntervalMs = parseNonNegativeMs(
  process.env['IV_HISTORY_DB_FLUSH_INTERVAL_MS'],
  marketDataDbFlushIntervalMs,
  'IV_HISTORY_DB_FLUSH_INTERVAL_MS',
);
const regimeDbFlushIntervalMs = parseNonNegativeMs(
  process.env['REGIME_DB_FLUSH_INTERVAL_MS'],
  marketDataDbFlushIntervalMs,
  'REGIME_DB_FLUSH_INTERVAL_MS',
);
const gexWallsDbFlushIntervalMs = parseNonNegativeMs(
  process.env['GEX_WALLS_DB_FLUSH_INTERVAL_MS'],
  marketDataDbFlushIntervalMs,
  'GEX_WALLS_DB_FLUSH_INTERVAL_MS',
);
const breakEvenDbFlushIntervalMs = parseNonNegativeMs(
  process.env['BREAK_EVEN_DB_FLUSH_INTERVAL_MS'],
  marketDataDbFlushIntervalMs,
  'BREAK_EVEN_DB_FLUSH_INTERVAL_MS',
);
const breakEvenCacheMaxRows = parsePositiveInteger(
  process.env['BREAK_EVEN_CACHE_MAX_ROWS'],
  // BTC + ETH × ~12 expiries ≤ 120 DTE × 24 hourly smiles × up to 120 days.
  100_000,
  'BREAK_EVEN_CACHE_MAX_ROWS',
);
const newsDbFlushIntervalMs = parseNonNegativeMs(
  process.env['NEWS_DB_FLUSH_INTERVAL_MS'],
  marketDataDbFlushIntervalMs,
  'NEWS_DB_FLUSH_INTERVAL_MS',
);
const gexWallsCacheMaxRows = parsePositiveInteger(
  process.env['GEX_WALLS_CACHE_MAX_ROWS'],
  // 90 days × 96 fifteen-minute slots × 3 underlyings ≈ 26k.
  50_000,
  'GEX_WALLS_CACHE_MAX_ROWS',
);
const dealerBookOiCacheMaxRows = parsePositiveInteger(
  process.env['DEALER_BOOK_OI_CACHE_MAX_ROWS'],
  5_000_000,
  'DEALER_BOOK_OI_CACHE_MAX_ROWS',
);
const dealerBookCacheMaxRows = parsePositiveInteger(
  process.env['DEALER_BOOK_CACHE_MAX_ROWS'],
  100_000,
  'DEALER_BOOK_CACHE_MAX_ROWS',
);
const ivHistoryCacheMaxRows = parsePositiveInteger(
  process.env['IV_HISTORY_CACHE_MAX_ROWS'],
  // Pending rows between daily flushes: BTC/ETH at 5 min (2.3k/day) plus ~30 swept
  // underlyings hourly (2.9k/day), so this covers weeks of failed flushes.
  250_000,
  'IV_HISTORY_CACHE_MAX_ROWS',
);
const regimeObservationsCacheMaxRows = parsePositiveInteger(
  process.env['REGIME_OBSERVATIONS_CACHE_MAX_ROWS'],
  200_000,
  'REGIME_OBSERVATIONS_CACHE_MAX_ROWS',
);
const ivHistorySizeWarnBytes = parseIvHistoryWarnBytes(process.env['IV_HISTORY_SIZE_WARN_BYTES']);
const shortStraddleSnapshotsEnabled = parseBoolean(
  process.env['SHORT_STRADDLE_SNAPSHOTS_ENABLED'],
  true,
);
const shortStraddleDbFlushIntervalMs = parseNonNegativeMs(
  process.env['SHORT_STRADDLE_DB_FLUSH_INTERVAL_MS'],
  5 * 60_000,
  'SHORT_STRADDLE_DB_FLUSH_INTERVAL_MS',
);
const shortStraddleQuoteMaxAgeMs = parseNonNegativeMs(
  process.env['SHORT_STRADDLE_QUOTE_MAX_AGE_MS'],
  60_000,
  'SHORT_STRADDLE_QUOTE_MAX_AGE_MS',
);
export const shortStraddleSnapshotStore: ShortStraddleSnapshotStore | null =
  shortStraddleSnapshotsEnabled && databaseUrl
    ? createShortStraddleSnapshotStore(databaseUrl)
    : null;
export const shortStraddleSnapshotService = shortStraddleSnapshotStore
  ? new ShortStraddleSnapshotService(shortStraddleSnapshotStore, {
      quoteMaxAgeMs: shortStraddleQuoteMaxAgeMs,
    })
  : null;
let shortStraddleLog: { warn: (obj: object, msg: string) => void } = console;
export const ivHistoryStore: IvHistoryStore = databaseUrl
  ? createIvHistoryStore(databaseUrl)
  : new NoopIvHistoryStore(ivHistorySizeWarnBytes);
export const ivBaselineHistory = new IvBaselineHistory(ivHistoryStore);
export const venueIvHistoryStore: VenueIvHistoryStore = databaseUrl
  ? PostgresVenueIvHistoryStore.fromConnectionString(databaseUrl)
  : new NoopVenueIvHistoryStore();
export const venueIvBaselineHistory = new VenueIvBaselineHistory(venueIvHistoryStore);
const venueIvHistoryCollector = venueIvHistoryStore.enabled
  ? new VenueIvHistoryCollector(venueIvHistoryStore)
  : null;
const IV_HISTORY_CORE_UNDERLYINGS = ['BTC', 'ETH'];
const IV_HISTORY_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export const ivHistoryService = new IvHistoryService({
  dvol: dvolService,
  store: ivHistoryStore,
  getSurfaceGrid: async (underlying: string) => {
    const entries = await buildIvSurfaceGrid({ underlying });
    // These collectors write straight to Postgres; the hourly sweep of every other
    // underlying must not add Neon writes.
    if (!IV_HISTORY_CORE_UNDERLYINGS.includes(underlying)) {
      return { rows: entries.map((e) => e.surfaceRow), venueRows: computeVenueSurfaceRows(entries) };
    }
    if (venueIvHistoryCollector != null) {
      try {
        await venueIvHistoryCollector.collect(entries, underlying);
      } catch (err: unknown) {
        shortStraddleLog.warn({ err: String(err) }, 'venue IV history collection failed');
      }
    }
    if (shortStraddleSnapshotService != null) {
      try {
        const normalizedUnderlying = underlying.toUpperCase();
        const spotPriceUsd = spotService.getSnapshot(normalizedUnderlying)?.lastPrice ?? Number.NaN;
        await shortStraddleSnapshotService.collect(entries, normalizedUnderlying, spotPriceUsd);
      } catch (err: unknown) {
        shortStraddleLog.warn(
          { err: String(err) },
          'short-straddle snapshot collector failed during IV history',
        );
      }
    }
    return { rows: entries.map((e) => e.surfaceRow), venueRows: computeVenueSurfaceRows(entries) };
  },
}, {
  underlyings: IV_HISTORY_CORE_UNDERLYINGS,
  sweep: {
    listUnderlyings: listPublicUnderlyings,
    intervalMs: IV_HISTORY_SWEEP_INTERVAL_MS,
    firstDelayMs: 5 * 60 * 1000,
  },
});
const localTradeStore = new SqliteTradeStore(
  process.env['TRADE_SQLITE_PATH'] ?? '.cache/ingest-trades.sqlite',
  { readOnly: true },
);
export const tradeStore: TradeHistoryReader = new MergedTradeStore(
  localTradeStore,
  databaseUrl ? PostgresTradeStore.fromConnectionString(databaseUrl) : null,
);

export const leadsStore: LeadsStore = databaseUrl
  ? PostgresLeadsStore.fromConnectionString(databaseUrl)
  : new NoopLeadsStore();

export const oiSnapshotStore: OiSnapshotStore = databaseUrl
  ? createOiSnapshotStore(databaseUrl)
  : new NoopOiSnapshotStore();

export const flowOiStore = new FlowOiWorkerStore(process.env['FLOW_OI_SQLITE_PATH'] ?? '.cache/flow-oi.sqlite', {
  connectionString: databaseUrl,
  flushIntervalMs: Math.max(86_400_000, Number(process.env['MARKET_DATA_DB_FLUSH_INTERVAL_MS']) || 86_400_000),
  log: logger,
});
export const flowOiRecorder = new FlowOiRecorder((tick) => flowOiStore.append(tick));
const flowOiPruneTimer = setInterval(() => {
  void flowOiStore.prune(Date.now() - 7 * 86_400_000)
    .catch((err: unknown) => logger.warn({ err: String(err) }, 'flow OI retention failed'));
}, 3_600_000);
flowOiPruneTimer.unref();

export const flowEvidenceService = new FlowEvidenceService({
  fastOi: flowOiStore,
  trades: localTradeStore,
  oi: {
    enabled: true,
    loadWindow: (query) => {
      const path = process.env['DEALER_BOOK_OI_CACHE_PATH'] ?? '.cache/dealer-book-oi-snapshots.ndjson';
      return readOiWindow([path, `${path}.flushing`], query);
    },
  },
  log: logger,
  live: (underlying) => flowService.getTrades(underlying),
  blocks: (underlying) => blockFlowService.getTrades(underlying),
});

export const dealerBookStore: DealerBookStore = databaseUrl
  ? createDealerBookStore(databaseUrl)
  : new NoopDealerBookStore();

// Longer than any realistic gap between book ticks (15 min) plus a restart.
const DEALER_FLOW_RETENTION_MS = 6 * 60 * 60 * 1000;
const dealerFlowTape = new DealerFlowTape(FLOW_ALWAYS_ON_UNDERLYINGS, DEALER_FLOW_RETENTION_MS);
flowService.subscribe((trade) => dealerFlowTape.record(trade.underlying, tapeTradeFromEvent(trade)));

const TRADE_STREAM_POLL_MS = 5_000;
let tradeStreamPollTimer: ReturnType<typeof setInterval> | null = null;

function startTradeStreamGapTracking(): void {
  let lastPollTs = Date.now();
  tradeStreamPollTimer = setInterval(() => {
    const now = Date.now();
    for (const h of flowService.getHealth()) {
      dealerFlowTape.setStreamState(h.underlying, h.venue, h.connected, lastPollTs, now);
    }
    lastPollTs = now;
  }, TRADE_STREAM_POLL_MS);
  tradeStreamPollTimer.unref?.();
}

let flowIndex: { underlying: string; toTs: number; lookup: IntervalFlowLookup } | null = null;
export const dealerBookService = new DealerBookService({
  underlyings: [...FLOW_ALWAYS_ON_UNDERLYINGS],
  oiSnapshotStore,
  dealerBookStore,
  listExpiries: async (underlying) => {
    const lists = await Promise.all(getAllAdapters().map((a) => a.listExpiries(underlying)));
    const all = new Set<string>();
    for (const list of lists) for (const e of list) all.add(e);
    return [...all].sort();
  },
  listVenues: () => getAllAdapters().map((a) => a.venue),
  fetchChain: async (venue: VenueId, underlying, expiry) => {
    try {
      return await getAdapter(venue).fetchOptionChain({ underlying, expiry });
    } catch {
      return null;
    }
  },
  fetchIntervalFlow: async (venue, exchangeSymbol, underlying, fromTs, toTs): Promise<IntervalFlow> => {
    // Every contract in a tick shares toTs, so the tape is indexed once per underlying per tick.
    if (flowIndex?.underlying !== underlying || flowIndex.toTs !== toTs) {
      flowIndex = { underlying, toTs, lookup: dealerFlowTape.lookup(underlying) };
    }
    return flowIndex.lookup(venue, exchangeSymbol, fromTs, toTs);
  },
  // Local spool only: reading the merged store would wake the Neon compute.
  prepareFlow: async (sinceTs) => {
    for (const underlying of FLOW_ALWAYS_ON_UNDERLYINGS) {
      await dealerFlowTape.backfill(underlying, localTradeStore, sinceTs);
    }
  },
});

registerBookLookup(dealerBookService.lookup);

export const gexWallStore: GexWallSnapshotStore = createGexWallStore(databaseUrl);
export const gexWallHistoryService = new GexWallHistoryService({
  underlyings: ['BTC', 'ETH', 'HYPE'],
  store: gexWallStore,
  getInputs: async (underlying) => {
    const { spotPrice, gex, gexProfile } = await getAllExpiriesGex(underlying);
    return { spotPrice, gex, gexProfile };
  },
});

async function deribitSmile(underlying: string, expiry: string) {
  const chain = await getAdapter('deribit').fetchOptionChain({ underlying, expiry });
  return smileFromVenueChain(chain);
}

export const breakEvenStore: BreakEvenSnapshotStore = createBreakEvenStore(databaseUrl);
export const breakEvenService = new BreakEvenService({
  underlyings: ['BTC', 'ETH'],
  store: breakEvenStore,
  listChains: async (underlying) => {
    const expiries = await getAdapter('deribit').listExpiries(underlying);
    const smiles = await Promise.all(expiries.map((expiry) => deribitSmile(underlying, expiry)));
    return smiles.filter((smile) => smile != null);
  },
  getChain: deribitSmile,
  getDailyCloses: async (underlying) => {
    if (!isSpotCandlesReady()) return [];
    const candles = await spotCandleService.getCandles(
      underlying as SpotCandleCurrency,
      86_400,
      DAILY_SPOT_HISTORY_DAYS,
    );
    return candles.map((candle) => candle.close);
  },
  getSpotHistory: async (underlying, stepMs, buckets) => {
    if (!isSpotCandlesReady()) return [];
    const resolution = stepMs >= 86_400_000 ? 86_400 : stepMs >= 14_400_000 ? 14_400 : 3_600;
    const candles = await spotCandleService.getCandles(
      underlying as SpotCandleCurrency,
      resolution,
      buckets,
    );
    return candles.map((candle) => ({ ts: candle.timestamp, close: candle.close }));
  },
});

export const newsImpact = new NewsImpact();
export const newsArchive = createNewsArchive(databaseUrl);
export const newsDelivery = createNewsDeliveryJournal();
export const newsPins = new NewsPinStore(
  process.env['NEWS_PINS_PATH'] ?? '.cache/news-pins.ndjson',
  console,
);
export const newsRelevance = new NewsRelevanceEngine({
  history: (fromMs, toMs) => newsArchive.between(fromMs, toMs),
  pins: () => newsPins.list(),
  pinsVersion: () => newsPins.version,
});

export const regimeStore: RegimeStore = databaseUrl
  ? createRegimeStore(databaseUrl)
  : new NoopRegimeStore();

const regimePersistence: RegimePersistence = {
  enabled: regimeStore.enabled,
  loadModel: async (underlying) => {
    const persisted = await regimeStore.loadModel(underlying);
    if (!persisted) return null;
    const hmm = persisted.hmm as RegimePersistedHmm;
    const standardization = persisted.standardization as RegimePersistedStandardization;
    return {
      underlying: persisted.underlying,
      fittedAt: persisted.fittedAt.getTime(),
      observationCount: persisted.observationCount,
      hmm,
      standardization,
      stateLabels: persisted.stateLabels,
    };
  },
  saveModel: async (model) => {
    await regimeStore.saveModel({
      underlying: model.underlying,
      fittedAt: new Date(model.fittedAt),
      observationCount: model.observationCount,
      nStates: model.hmm.nStates,
      hmm: model.hmm,
      standardization: model.standardization,
      stateLabels: model.stateLabels,
    });
  },
  loadObservationsSince: async ({ underlyings, since }) => {
    const rows = await regimeStore.loadObservationsSince({
      underlyings,
      since: new Date(since),
    });
    return rows.map((r) => ({
      underlying: r.underlying,
      ts: r.ts.getTime(),
      features: r.features,
      posterior: r.posterior,
      dominant: r.dominant,
    }));
  },
  saveObservation: async (row) => {
    await regimeStore.saveObservation({
      underlying: row.underlying,
      ts: new Date(row.ts),
      features: row.features,
      posterior: row.posterior,
      dominant: row.dominant,
    });
  },
};

// RegimeService is BTC/ETH-only because IvHistoryService only seeds 30d ATM
// for those two underlyings (DVOL coverage). Other assets would need to
// accumulate ~30 days of live snapshots before fits are usable.
export const regimeService = new RegimeService(
  {
    underlyings: ['BTC', 'ETH'],
    store: regimePersistence,
    getRegimeInputs: async (underlying) => buildRegimeInputs(underlying),
  },
  { intervalMs: 5 * 60 * 1000, fitHmm: createWorkerHmmFitter() },
);

interface RegimePersistedHmm {
  nStates: number;
  pi: number[];
  A: number[][];
  mu: number[][];
  sigma2: number[][];
}

interface RegimePersistedStandardization {
  means: number[];
  stds: number[];
}

async function buildRegimeInputs(underlying: string): Promise<RegimeInputs> {
  const ts = Date.now();
  const ivQuery = ivHistoryService.query(underlying, 30).tenors['30d'].current;
  const atmIv30d = ivQuery.atmIv;
  const rr25d_30d = ivQuery.rr25d;
  const bfly25d_30d = ivQuery.bfly25d;

  let basis30d: number | null = null;
  try {
    const entries = await buildIvSurfaceGrid({ underlying });
    if (venueIvHistoryCollector != null) {
      try {
        await venueIvHistoryCollector.collect(entries, underlying);
      } catch (err: unknown) {
        shortStraddleLog.warn({ err: String(err) }, 'venue IV history collection failed');
      }
    }
    const points = entries
      .filter((e) => e.basisPct != null)
      .map((e) => ({ dte: e.dte, basisPct: e.basisPct as number }));
    basis30d = interpBasisToTenor(points, 30);
  } catch {
    // Surface grid fetch failures are non-fatal — feed yields a null-feature
    // snapshot which RegimeService skips without breaking the buffer.
  }

  return { ts, atmIv30d, rr25d_30d, bfly25d_30d, basis30d };
}

let ivHistoryStorageAlarmTimer: ReturnType<typeof setInterval> | null = null;

const serviceHealth = {
  dvol: false,
  spot: false,
  spotCandles: false,
  instrumentCandles: false,
  flow: false,
  blockFlow: false,
  ivHistory: false,
  regime: false,
  news: false,
  dealerBook: false,
};

export function isDvolReady(): boolean {
  return serviceHealth.dvol;
}
export function isSpotReady(): boolean {
  return serviceHealth.spot;
}
export function isSpotCandlesReady(): boolean {
  return serviceHealth.spotCandles;
}
export function isInstrumentCandlesReady(): boolean {
  return serviceHealth.instrumentCandles;
}
export function isFlowReady(): boolean {
  return serviceHealth.flow;
}
export function isBlockFlowReady(): boolean {
  return serviceHealth.blockFlow;
}
export function isIvHistoryReady(): boolean {
  return serviceHealth.ivHistory;
}
export function isRegimeReady(): boolean {
  return serviceHealth.regime;
}
export function isNewsReady(): boolean {
  return serviceHealth.news && (newsService?.isReady() ?? false) && (newsService?.isClassifying() ?? false);
}

// Two years of daily closes so the 60D/90D vol cone has several independent windows.
// Shared by the richness reading and the Alpha scanners so their cone percentiles agree.
export const DAILY_SPOT_HISTORY_DAYS = 730;
const DVOL_UNDERLYINGS = new Set<string>(['BTC', 'ETH']);

export const volRichnessSource = createVolRichnessSource({
  now: Date.now,
  getDailyCandles: async (underlying) =>
    isSpotCandlesReady() && isSpotCandleUnderlying(underlying)
      ? spotCandleService.getCandles(underlying, 86_400, DAILY_SPOT_HISTORY_DAYS)
      : [],
  getIvHistory: (underlying, windowDays) =>
    isIvHistoryReady() ? ivHistoryService.query(underlying, windowDays) : null,
  getStoredIv: (underlying) => ivBaselineHistory.get(underlying),
  getDvolPercentile1y: (underlying) =>
    isDvolReady() && DVOL_UNDERLYINGS.has(underlying)
      ? (dvolService.getSnapshot(underlying)?.ivp ?? null)
      : null,
});

let ivHistoryStorageStatsCache: Promise<IvHistoryStorageStats> | null = null;

export function getIvHistoryStorageStats(): Promise<IvHistoryStorageStats> {
  ivHistoryStorageStatsCache ??= loadIvHistoryStorageStats();
  return ivHistoryStorageStatsCache;
}

function loadIvHistoryStorageStats(): Promise<IvHistoryStorageStats> {
  return ivHistoryStore.getStorageStats().catch(() => ({
    enabled: ivHistoryStore.enabled,
    bytes: null,
    thresholdBytes: ivHistorySizeWarnBytes,
    warning: false,
  }));
}

export async function bootstrapServices(log: FastifyBaseLogger) {
  const start = Date.now();
  shortStraddleLog = log;
  shortStraddleSnapshotService?.setLogger(log);
  dealerBookService.setLogger(log);
  gexWallHistoryService.setLogger(log);
  breakEvenService.setLogger(log);
  if (shortStraddleSnapshotsEnabled && !databaseUrl) {
    log.warn({ reason: 'DATABASE_URL missing' }, 'short-straddle snapshot collection disabled');
  }

  // DVOL only exists for BTC and ETH on Deribit — no index for other assets.
  // Flow and spot cover every asset that has options on at least one venue.
  // Keep this list in sync with `UNDERLYINGS`/`SPOT_SYMBOLS` in @oggregator/ingest;
  // both processes maintain independent TradeRuntime instances against the
  // same venue universe.
  const [dvol, spot, flow, blockFlow, spotCandles, instrumentCandles, indexPrice] =
    await Promise.allSettled([
      dvolService.start(['BTC', 'ETH']),
      spotService.start([
        'BTCUSDT',
        'ETHUSDT',
        'SOLUSDT',
        'DOGEUSDT',
        'XRPUSDT',
        'BNBUSDT',
        'AVAXUSDT',
        'TRXUSDT',
        'HYPEUSDT',
        'LTCUSDT',
        'ADAUSDT',
        'SUIUSDT',
        'XAUTUSDT',
        'AAVEUSDT',
        'ORDIUSDT',
        'WLFIUSDT',
        'ENAUSDT',
        'PENDLEUSDT',
        'TRUMPUSDT',
      ]),
      flowService.start([...FLOW_ALWAYS_ON_UNDERLYINGS]),
      blockFlowService.start(),
      spotCandleService.start(),
      instrumentCandleService.start(),
      indexPriceService.start({
        gateio: true,
        coincallUnderlyings: ['MNT', 'LIT', 'KAS'],
      }),
    ]);

  if (dvol.status === 'fulfilled') {
    serviceHealth.dvol = true;
    log.info('DVOL service started');
  } else log.warn({ err: String(dvol.reason) }, 'DVOL service failed');

  if (spot.status === 'fulfilled') {
    serviceHealth.spot = true;
    log.info('spot service started');
  } else log.warn({ err: String(spot.reason) }, 'spot service failed');

  if (flow.status === 'fulfilled') {
    const recordingFrom = Date.now();
    for (const underlying of FLOW_ALWAYS_ON_UNDERLYINGS) {
      dealerFlowTape.markRecording(underlying, recordingFrom);
    }
    startTradeStreamGapTracking();
    serviceHealth.flow = true;
    log.info('flow service started');
  } else log.warn({ err: String(flow.reason) }, 'flow service failed');

  if (blockFlow.status === 'fulfilled') {
    serviceHealth.blockFlow = true;
    log.info('block flow service started');
  } else log.warn({ err: String(blockFlow.reason) }, 'block flow service failed');

  if (spotCandles.status === 'fulfilled') {
    serviceHealth.spotCandles = true;
    log.info('spot-candles service started');
  } else log.warn({ err: String(spotCandles.reason) }, 'spot-candles service failed');

  if (instrumentCandles.status === 'fulfilled') {
    serviceHealth.instrumentCandles = true;
    log.info('instrument-candles service started');
  } else log.warn({ err: String(instrumentCandles.reason) }, 'instrument-candles service failed');

  if (indexPrice.status === 'rejected') {
    log.warn({ err: String(indexPrice.reason) }, 'index price runtime failed');
  }

  // IvHistoryService must start AFTER DVOL so seedFromDvol sees candles, and
  // AFTER adapters so the first snapshot's surface grid has chains to read.
  try {
    await ivHistoryService.start();
    serviceHealth.ivHistory = true;
    log.info('IV history service started');
  } catch (err: unknown) {
    log.warn({ err: String(err) }, 'IV history service failed');
  }

  // RegimeService must start AFTER IvHistoryService — it reads the 30d
  // constant-maturity ATM/RR/butterfly from the IV history query result.
  try {
    await regimeService.start();
    serviceHealth.regime = true;
    log.info('regime service started');
  } catch (err: unknown) {
    log.warn({ err: String(err) }, 'regime service failed');
  }

  try {
    await dealerBookService.start();
    serviceHealth.dealerBook = true;
    log.info('dealer book service started');
  } catch (err: unknown) {
    log.warn({ err: String(err) }, 'dealer book service failed');
  }

  exposureRecorder?.start();
  await volHeatmapRuntime?.start(['BTC', 'ETH']);

  // Not awaited: the one-time storage hydrate must not hold up readiness.
  void gexWallHistoryService.start().then(() => log.info('GEX-wall history sampler started'));
  void breakEvenService.start().then(() => log.info('break-even smile sampler started'));

  startIvHistoryStorageAlarm(log);
  startSettlementJob(log);
  startPaperTradeFollower(log, (underlying) => spotService.getSnapshot(underlying)?.lastPrice ?? null);

  newsService = createNewsRuntimeFromEnv(process.env, log, newsArchive, newsDelivery);
  if (newsService) {
    try {
      newsImpact.start(perpTickerService, newsDelivery, newsRelevance);
      await newsService.start();
      serviceHealth.news = true;
      log.info('news service started');
    } catch (err: unknown) {
      log.warn({ err: String(err) }, 'news service failed');
    }
  } else {
    log.info('news service disabled (OP_FEED_BASE_URL / OP_FEED_SECRET not set)');
  }

  log.info({ ms: Date.now() - start, health: serviceHealth }, 'services bootstrapped');
}

export async function disposeServiceStores(): Promise<void> {
  clearInterval(flowOiPruneTimer);
  if (tradeStreamPollTimer) {
    clearInterval(tradeStreamPollTimer);
    tradeStreamPollTimer = null;
  }
  if (ivHistoryStorageAlarmTimer) {
    clearInterval(ivHistoryStorageAlarmTimer);
    ivHistoryStorageAlarmTimer = null;
  }
  regimeService.dispose();
  gexWallHistoryService.dispose();
  breakEvenService.dispose();
  newsImpact.stop();
  newsService?.dispose();
  disposeSettlementJob();
  await flowOiStore.dispose();
  disposePaperTradeFollower();
}

function createOiSnapshotStore(connectionString: string): OiSnapshotStore {
  const postgres = PostgresOiSnapshotStore.fromConnectionString(connectionString);
  if (dealerBookDbFlushIntervalMs === 0) return postgres;
  return new DeferredOiSnapshotStore(
    postgres,
    {
      flushIntervalMs: dealerBookDbFlushIntervalMs,
      cachePath:
        process.env['DEALER_BOOK_OI_CACHE_PATH'] ?? '.cache/dealer-book-oi-snapshots.ndjson',
      maxPendingRows: dealerBookOiCacheMaxRows,
      flushOnDispose: parseBoolean(process.env['DEALER_BOOK_DB_FLUSH_ON_DISPOSE']),
    },
    console,
  );
}

function createDealerBookStore(connectionString: string): DealerBookStore {
  const postgres = PostgresDealerBookStore.fromConnectionString(connectionString);
  if (dealerBookDbFlushIntervalMs === 0) return postgres;
  return new DeferredDealerBookStore(
    postgres,
    {
      flushIntervalMs: dealerBookDbFlushIntervalMs,
      cachePath: process.env['DEALER_BOOK_CACHE_PATH'] ?? '.cache/dealer-book-latest.ndjson',
      maxPendingRows: dealerBookCacheMaxRows,
      flushOnDispose: parseBoolean(process.env['DEALER_BOOK_DB_FLUSH_ON_DISPOSE']),
    },
    console,
  );
}

function createGexWallStore(connectionString: string | undefined): GexWallSnapshotStore {
  const delegate: GexWallSnapshotStore = connectionString
    ? PostgresGexWallSnapshotStore.fromConnectionString(connectionString)
    : new NoopGexWallSnapshotStore();
  if (delegate.enabled && gexWallsDbFlushIntervalMs === 0) return delegate;
  return new DeferredGexWallSnapshotStore(
    delegate,
    {
      // Without a database the flush only prunes the local cache, so it still runs daily.
      flushIntervalMs: gexWallsDbFlushIntervalMs === 0 ? DAY_MS : gexWallsDbFlushIntervalMs,
      cachePath: process.env['GEX_WALLS_CACHE_PATH'] ?? '.cache/gex-wall-snapshots.ndjson',
      maxPendingRows: gexWallsCacheMaxRows,
      retentionMs: GEX_WALL_RETENTION_MS,
      flushOnDispose: parseBoolean(process.env['GEX_WALLS_DB_FLUSH_ON_DISPOSE']),
    },
    console,
  );
}

function createBreakEvenStore(connectionString: string | undefined): BreakEvenSnapshotStore {
  const delegate: BreakEvenSnapshotStore = connectionString
    ? PostgresBreakEvenSnapshotStore.fromConnectionString(connectionString)
    : new NoopBreakEvenSnapshotStore();
  if (delegate.enabled && breakEvenDbFlushIntervalMs === 0) return delegate;
  return new DeferredBreakEvenSnapshotStore(
    delegate,
    {
      flushIntervalMs: breakEvenDbFlushIntervalMs === 0 ? DAY_MS : breakEvenDbFlushIntervalMs,
      cachePath: process.env['BREAK_EVEN_CACHE_PATH'] ?? '.cache/break-even-snapshots.ndjson',
      maxPendingRows: breakEvenCacheMaxRows,
      expiryGraceMs: BREAK_EVEN_EXPIRY_GRACE_MS,
      flushOnDispose: parseBoolean(process.env['BREAK_EVEN_DB_FLUSH_ON_DISPOSE']),
    },
    console,
  );
}

function createNewsArchive(connectionString: string | undefined): NewsArchive {
  const delegate: NewsStore = connectionString
    ? PostgresNewsStore.fromConnectionString(connectionString)
    : new NoopNewsStore();
  return new NewsArchive(
    delegate,
    {
      // The archive is also the read cache, so it never runs write-through; 0 keeps it daily.
      flushIntervalMs: newsDbFlushIntervalMs === 0 ? DAY_MS : newsDbFlushIntervalMs,
      cachePath: process.env['NEWS_CACHE_PATH'] ?? '.cache/news-items.ndjson',
      // With Postgres only the 1Y window ever pages past this; without it the cache is the archive.
      localRetentionMs: (delegate.enabled ? 30 : 90) * DAY_MS,
      retentionMs: 400 * DAY_MS,
      maxPendingRows: 100_000,
      flushOnDispose: parseBoolean(process.env['NEWS_DB_FLUSH_ON_DISPOSE']),
    },
    console,
    newsImpact,
  );
}

function createIvHistoryStore(connectionString: string): IvHistoryStore {
  const postgres = PostgresIvHistoryStore.fromConnectionString(
    connectionString,
    ivHistorySizeWarnBytes,
  );
  if (ivHistoryDbFlushIntervalMs === 0) return postgres;
  return new DeferredIvHistoryStore(
    postgres,
    {
      flushIntervalMs: ivHistoryDbFlushIntervalMs,
      cachePath: process.env['IV_HISTORY_CACHE_PATH'] ?? '.cache/iv-history-points.ndjson',
      maxPendingRows: ivHistoryCacheMaxRows,
      thresholdBytes: ivHistorySizeWarnBytes,
      flushOnDispose: parseBoolean(process.env['IV_HISTORY_DB_FLUSH_ON_DISPOSE']),
    },
    console,
  );
}

function createRegimeStore(connectionString: string): RegimeStore {
  const postgres = PostgresRegimeStore.fromConnectionString(connectionString);
  if (regimeDbFlushIntervalMs === 0) return postgres;
  return new DeferredRegimeStore(
    postgres,
    {
      flushIntervalMs: regimeDbFlushIntervalMs,
      observationsCachePath:
        process.env['REGIME_OBSERVATIONS_CACHE_PATH'] ?? '.cache/regime-observations.ndjson',
      modelsCachePath: process.env['REGIME_MODELS_CACHE_PATH'] ?? '.cache/regime-models.ndjson',
      maxPendingRows: regimeObservationsCacheMaxRows,
      flushOnDispose: parseBoolean(process.env['REGIME_DB_FLUSH_ON_DISPOSE']),
    },
    console,
  );
}

function createShortStraddleSnapshotStore(
  connectionString: string,
): DeferredShortStraddleSnapshotStore {
  const postgres = PostgresShortStraddleSnapshotStore.fromConnectionString(connectionString);
  return new DeferredShortStraddleSnapshotStore(
    postgres,
    {
      flushIntervalMs: shortStraddleDbFlushIntervalMs,
      cachePath:
        process.env['SHORT_STRADDLE_SNAPSHOT_CACHE_PATH'] ??
        '.cache/short-straddle-snapshots.ndjson',
    },
    console,
  );
}

function parseNonNegativeMs(value: string | undefined, fallback: number, envName: string): number {
  if (value == null || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${envName} must be a non-negative integer`);
  }
  return parsed;
}

function parsePositiveInteger(
  value: string | undefined,
  fallback: number,
  envName: string,
): number {
  if (value == null || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${envName} must be a positive integer`);
  }
  return parsed;
}

function parseBoolean(value: string | undefined, fallback = false): boolean {
  if (value == null || value.trim() === '') return fallback;
  return value === '1' || value.toLowerCase() === 'true';
}

function parseIvHistoryWarnBytes(value: string | undefined): number {
  if (!value) return DEFAULT_IV_HISTORY_SIZE_WARN_BYTES;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_IV_HISTORY_SIZE_WARN_BYTES;
}

function startIvHistoryStorageAlarm(log: FastifyBaseLogger): void {
  if (ivHistoryStorageAlarmTimer || !ivHistoryStore.enabled) return;

  const check = async () => {
    try {
      ivHistoryStorageStatsCache = loadIvHistoryStorageStats();
      const stats = await ivHistoryStorageStatsCache;
      if (!stats.warning || stats.bytes == null) return;
      log.warn(
        { bytes: stats.bytes, thresholdBytes: stats.thresholdBytes },
        'IV history storage size warning',
      );
    } catch (err: unknown) {
      log.warn({ err: String(err) }, 'IV history storage size check failed');
    }
  };

  void check();
  ivHistoryStorageAlarmTimer = setInterval(() => {
    void check();
  }, DAY_MS);
  ivHistoryStorageAlarmTimer.unref?.();
}
