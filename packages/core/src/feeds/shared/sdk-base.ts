import { BaseAdapter } from './base.js';
import { feedLogger } from '../../utils/logger.js';
import type { VenueCapabilities, StreamHandlers } from './types.js';

const recorderLog = feedLogger('sdk-base');
import type {
  ChainRequest,
  VenueOptionChain,
  NormalizedOptionContract,
  VenueDelta,
  VenueStatus,
  VenueConnectionState,
  OptionGreeks,
  EstimatedFees,
} from '../../core/types.js';
import { EMPTY_GREEKS } from '../../core/types.js';
import type { VenueId, OptionRight } from '../../types/common.js';
import { VENUE_FEE_CAP } from '../../core/fees.js';

const FEED_WATCHDOG_INTERVAL_MS = 30_000;
const DEFAULT_FEED_STALENESS_THRESHOLD_MS = 5 * 60 * 1000;
// Heartbeat replies keep transport activity fresh on a socket that has stopped delivering
// quotes, so the transport check alone never fires on most venues. Matches the chain
// runtime's STALE_AFTER_MS, the point where the UI already shows the venue as stale.
const DEFAULT_QUOTE_STALENESS_THRESHOLD_MS = 3 * 60 * 1000;
const DEFAULT_QUOTE_FRESHNESS_MS = 5 * 60 * 1000;
// A reconnect blip should not blank the chain, but a socket that stays down must not keep
// serving its last quotes as live for the full freshness window.
const DISCONNECTED_QUOTE_GRACE_MS = 30_000;
const SURFACE_COVERAGE_REFRESH_MS = 10 * 60 * 1000;
const MS_PER_DAY = 86_400_000;
const DEFAULT_EXPIRY_HOUR_UTC = 8;

export interface SurfaceCoverageConfig {
  underlyings: readonly string[];
  maxDteDays: number;
}

// The IV surface / IV history path reads ATM and 10Δ/25Δ wings for every listed
// expiry out to ~120d. Venues that subscribe on demand only quote whatever chains a
// browser happens to have open, so those expiries are pinned at boot instead.
export const DEFAULT_SURFACE_COVERAGE: SurfaceCoverageConfig = {
  underlyings: ['BTC', 'ETH'],
  maxDteDays: 120,
};

function splitUnderlyingFamily(underlying: string): { base: string; settle: string | null } {
  const [base, settle] = underlying.split('_');
  return { base: base ?? underlying, settle: settle ?? null };
}

function expiryDateToMs(expiry: string): number | null {
  const ts = Date.parse(`${expiry}T${String(DEFAULT_EXPIRY_HOUR_UTC).padStart(2, '0')}:00:00Z`);
  return Number.isFinite(ts) ? ts : null;
}

interface FeedConnectionSnapshot {
  connected: boolean;
  lastActivityAt: number;
  connectedAt: number;
}

export interface CachedInstrument {
  symbol: string;
  exchangeSymbol: string;
  base: string;
  quote: string;
  settle: string;
  expiry: string;
  expirationTimestamp?: number | null;
  strike: number;
  right: OptionRight;
  inverse: boolean;
  contractSize: number | null;
  contractMultiplierBase?: number | null;
  contractValueCurrency?: string | null;
  tickSize: number | null;
  minQty: number | null;
  lotSize?: number | null;
  /** Smallest order value the venue accepts: size × option mark, in USD. */
  minNotionalUsd?: number | null;
  makerFee: number | null;
  takerFee: number | null;
}

export interface QuoteRecorderEvent {
  venue: VenueId;
  exchangeSymbol: string;
  ts: number;
  markPrice: number | null;
  openInterest?: {
    value: number;
    timestamp: number;
    underlying: string;
    timing?: 'sampled' | 'exchange';
  };
}

export type QuoteRecorder = (event: QuoteRecorderEvent) => void;

export interface QuoteEmitOptions {
  /** False for REST snapshots and timer-driven refreshes, which must not count as stream liveness. */
  live?: boolean;
}

export const REST_QUOTE: QuoteEmitOptions = { live: false };

export interface LiveQuote {
  bidPrice: number | null;
  askPrice: number | null;
  bidSize: number | null;
  askSize: number | null;
  markPrice: number | null;
  lastPrice: number | null;
  underlyingPrice: number | null;
  indexPrice: number | null;
  volume24h: number | null;
  /** Open interest normalized to contract count. */
  openInterest: number | null;
  openInterestTimestamp?: number;
  openInterestTiming?: 'sampled' | 'exchange';
  /** USD-denominated open interest notional, either venue-native or derived from contract metadata. */
  openInterestUsd: number | null;
  /** USD-denominated 24h volume when the venue provides it natively (Bybit turnover). */
  volume24hUsd: number | null;
  greeks: OptionGreeks;
  timestamp: number;
}

export abstract class SdkBaseAdapter extends BaseAdapter {
  abstract override readonly venue: VenueId;
  override readonly capabilities: VenueCapabilities = {
    optionChain: true,
    greeks: true,
    websocket: true,
  };

  protected instruments: CachedInstrument[] = [];
  private underlyingMatchCache: {
    source: CachedInstrument[];
    length: number;
    byRequest: Map<string, Set<string>>;
  } | null = null;
  protected quoteStore = new Map<string, LiveQuote>();
  protected instrumentMap = new Map<string, CachedInstrument>();
  protected symbolIndex = new Map<string, string>();
  protected marketsLoaded = false;
  protected requestRefCounts = new Map<string, number>();
  protected handlerRefCounts = new Map<StreamHandlers, number>();
  private lastExchangeHealth: VenueStatus | null = null;
  // `${base}:${expiry}` keys with a live delta subscriber. Surface-coverage pins keep
  // upstream subscriptions for chains nobody streams; their quotes skip delta building.
  private readonly deltaChainRefCounts = new Map<string, number>();
  protected feedStalenessThresholdMs = DEFAULT_FEED_STALENESS_THRESHOLD_MS;
  // null opts a venue out, for adapters that run their own quote-level staleness check.
  protected quoteStalenessThresholdMs: number | null = DEFAULT_QUOTE_STALENESS_THRESHOLD_MS;
  private lastQuoteAt = 0;
  private lastQuoteWatchdogRestartAt = 0;
  protected quoteFreshnessMs = DEFAULT_QUOTE_FRESHNESS_MS;
  private feedWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private surfaceCoverageTimer: ReturnType<typeof setInterval> | null = null;
  private surfaceCoverageRunning = false;
  private lastWatchdogReconnectAt = 0;
  protected surfaceCoverage: SurfaceCoverageConfig | null = null;
  protected readonly pinnedChainKeys = new Set<string>();

  protected abstract initClients(): void;
  protected abstract fetchInstruments(): Promise<CachedInstrument[]>;
  protected abstract subscribeChain(
    underlying: string,
    expiry: string,
    instruments: CachedInstrument[],
  ): Promise<void>;
  protected async unsubscribeChain(
    _underlying: string,
    _expiry: string,
    _instruments: CachedInstrument[],
  ): Promise<void> {}
  protected abstract unsubscribeAll(): Promise<void>;

  protected async afterMarketsLoaded(): Promise<void> {}

  // Number of nearest expiries to eagerly subscribe at boot.
  // Covers what users look at 90% of the time — data is live before the UI asks.
  protected eagerExpiryCount = 3;

  override async loadMarkets(force = false): Promise<void> {
    if (this.marketsLoaded && !force) return;
    this.initClients();
    this.instruments = await this.fetchInstruments();
    this.instrumentMap.clear();
    this.symbolIndex.clear();
    for (const inst of this.instruments) {
      this.instrumentMap.set(inst.exchangeSymbol, inst);
      this.symbolIndex.set(inst.symbol, inst.exchangeSymbol);
    }
    this.marketsLoaded = true;
    await this.afterMarketsLoaded();

    await this.eagerSubscribe();
    // Background: pinning ~1k topics takes several seconds on rate-limited venues
    // and must not hold up the bootstrap of the other adapters.
    void this.ensureSurfaceCoverage();
    this.startSurfaceCoverageRefresh();
    this.startFeedWatchdog();
  }

  /** Expiries of `underlying` that expire within the coverage window, nearest first. */
  protected surfaceCoverageExpiries(underlying: string, now = Date.now()): string[] {
    const config = this.surfaceCoverage;
    if (config == null || !config.underlyings.includes(underlying)) return [];

    const horizon = now + config.maxDteDays * MS_PER_DAY;
    const byExpiry = new Map<string, number>();
    for (const inst of this.instruments) {
      if (inst.base !== underlying) continue;
      const ts = inst.expirationTimestamp ?? expiryDateToMs(inst.expiry);
      if (ts == null) continue;
      const prev = byExpiry.get(inst.expiry);
      if (prev == null || ts < prev) byExpiry.set(inst.expiry, ts);
    }

    return [...byExpiry.entries()]
      .filter(([, ts]) => ts > now && ts <= horizon)
      .map(([expiry]) => expiry)
      .sort();
  }

  /**
   * Subscribes and pins every coverage expiry. Pinned chains survive the last
   * browser releasing them; expired keys are dropped. Every run re-issues
   * subscribeChain for all wanted keys — venue planners skip topics that are
   * already live, so this only sends frames for new expiries/strikes or for
   * subscriptions a failed control call silently dropped.
   */
  protected async ensureSurfaceCoverage(): Promise<void> {
    if (this.surfaceCoverage == null || this.surfaceCoverageRunning) return;
    this.surfaceCoverageRunning = true;
    try {
      const wanted = new Set<string>();
      for (const underlying of this.surfaceCoverage.underlyings) {
        for (const expiry of this.surfaceCoverageExpiries(underlying)) {
          const key = `${underlying}:${expiry}`;
          wanted.add(key);

          const matching = this.instruments.filter(
            (i) => i.base === underlying && i.expiry === expiry,
          );
          if (matching.length === 0) continue;
          try {
            await this.subscribeChain(underlying, expiry, matching);
            this.pinnedChainKeys.add(key);
          } catch (err: unknown) {
            recorderLog.warn(
              { venue: this.venue, underlying, expiry, err: String(err) },
              'surface coverage subscribe failed; will retry on next refresh',
            );
          }
        }
      }

      for (const key of this.pinnedChainKeys) {
        if (!wanted.has(key)) this.pinnedChainKeys.delete(key);
      }

      if (wanted.size > 0) {
        recorderLog.info(
          { venue: this.venue, pinned: this.pinnedChainKeys.size, wanted: wanted.size },
          'surface coverage ensured',
        );
      }
    } finally {
      this.surfaceCoverageRunning = false;
    }
  }

  private startSurfaceCoverageRefresh(): void {
    if (this.surfaceCoverage == null || this.surfaceCoverageTimer != null) return;
    this.surfaceCoverageTimer = setInterval(() => {
      void this.ensureSurfaceCoverage();
    }, SURFACE_COVERAGE_REFRESH_MS);
  }

  protected async eagerSubscribe(): Promise<void> {
    const underlyings = await this.listUnderlyings();

    for (const underlying of underlyings) {
      const expiries = await this.listExpiries(underlying);
      const nearest = expiries.slice(0, this.eagerExpiryCount);

      for (const expiry of nearest) {
        const matching = this.instruments.filter(
          (i) => i.base === underlying && i.expiry === expiry,
        );
        if (matching.length > 0) {
          await this.subscribeChain(underlying, expiry, matching);
        }
      }
    }
  }

  override async listUnderlyings(): Promise<string[]> {
    return [...new Set(this.instruments.map((i) => i.base))].sort();
  }

  private matchesRequestedUnderlying(requestUnderlying: string, instrumentBase: string): boolean {
    if (requestUnderlying === instrumentBase) return true;
    return this.matchingBases(requestUnderlying).has(instrumentBase);
  }

  // Alias resolution scans the whole instrument list, and it runs once per instrument on every
  // chain fetch; uncached that was quadratic and a top CPU cost of the dealer-book and surface
  // passes. Adapters push into `instruments` in place, so the cache keys on identity and length.
  private matchingBases(requestUnderlying: string): Set<string> {
    let cache = this.underlyingMatchCache;
    if (cache?.source !== this.instruments || cache.length !== this.instruments.length) {
      cache = { source: this.instruments, length: this.instruments.length, byRequest: new Map() };
      this.underlyingMatchCache = cache;
    }
    let bases = cache.byRequest.get(requestUnderlying);
    if (bases == null) {
      bases = new Set();
      for (const base of new Set(this.instruments.map((entry) => entry.base))) {
        if (this.resolvesToUnderlying(requestUnderlying, base)) bases.add(base);
      }
      cache.byRequest.set(requestUnderlying, bases);
    }
    return bases;
  }

  private resolvesToUnderlying(requestUnderlying: string, instrumentBase: string): boolean {
    if (requestUnderlying === instrumentBase) return true;

    const request = splitUnderlyingFamily(requestUnderlying);
    if (request.settle != null) return false;

    const instrument = splitUnderlyingFamily(instrumentBase);
    if (request.base !== instrument.base) return false;
    if (this.instruments.some((entry) => entry.base === request.base)) return false;

    const aliasBases = new Set(
      this.instruments
        .filter((entry) => splitUnderlyingFamily(entry.base).base === request.base)
        .map((entry) => entry.base),
    );
    return aliasBases.size === 1 && aliasBases.has(instrumentBase);
  }

  private matchingInstruments(underlying: string, expiry: string): CachedInstrument[] {
    return this.instruments.filter(
      (instrument) =>
        this.matchesRequestedUnderlying(underlying, instrument.base) &&
        instrument.expiry === expiry,
    );
  }

  private matchingEffectiveUnderlying(underlying: string, matching: CachedInstrument[]): string {
    return matching[0]?.base ?? underlying;
  }

  override async listExpiries(underlying: string): Promise<string[]> {
    const expiries = new Set<string>();
    for (const inst of this.instruments) {
      if (this.matchesRequestedUnderlying(underlying, inst.base)) expiries.add(inst.expiry);
    }
    return [...expiries].sort();
  }

  async listExpiryTimestamps(
    underlying: string,
  ): Promise<Array<{ expiry: string; expiryTs: number | null }>> {
    const byExpiry = new Map<string, number | null>();
    for (const inst of this.instruments) {
      if (!this.matchesRequestedUnderlying(underlying, inst.base)) continue;
      const ts = inst.expirationTimestamp ?? null;
      const prev = byExpiry.get(inst.expiry);
      if (prev === undefined) {
        byExpiry.set(inst.expiry, ts);
      } else if (ts != null && (prev == null || ts < prev)) {
        byExpiry.set(inst.expiry, ts);
      }
    }
    return [...byExpiry.entries()]
      .map(([expiry, expiryTs]) => ({ expiry, expiryTs }))
      .sort((a, b) => a.expiry.localeCompare(b.expiry));
  }

  override fetchOptionChain(request: ChainRequest): Promise<VenueOptionChain> {
    const matching = this.matchingInstruments(request.underlying, request.expiry);
    const contracts: Record<string, NormalizedOptionContract> = {};
    const now = Date.now();
    const staleAtOrBefore = this.disconnectedQuoteCutoff(now);

    for (const inst of matching) {
      const quote = this.freshQuote(inst.exchangeSymbol, now, staleAtOrBefore);
      contracts[inst.symbol] = this.buildContract(inst, quote ?? null);
    }

    return Promise.resolve({
      venue: this.venue,
      underlying: request.underlying,
      expiry: request.expiry,
      asOf: Date.now(),
      contracts,
    });
  }

  async subscribe(request: ChainRequest, handlers: StreamHandlers): Promise<() => Promise<void>> {
    const matching = this.matchingInstruments(request.underlying, request.expiry);
    const effectiveUnderlying = this.matchingEffectiveUnderlying(request.underlying, matching);
    const key = `${effectiveUnderlying}:${request.expiry}`;

    if (matching.length === 0) {
      handlers.onStatus({
        venue: this.venue,
        state: 'down',
        ts: Date.now(),
        message: 'no instruments for request',
      });
      return async () => {};
    }

    handlers.onStatus({ venue: this.venue, state: 'connected', ts: Date.now() });
    if (this.lastExchangeHealth != null) handlers.onStatus(this.lastExchangeHealth);

    const deltaChainKeys = [...new Set(matching.map((inst) => `${inst.base}:${inst.expiry}`))];
    this.retainDeltaChains(deltaChainKeys);

    const handlerRefCount = this.handlerRefCounts.get(handlers) ?? 0;
    this.handlerRefCounts.set(handlers, handlerRefCount + 1);
    if (handlerRefCount === 0) {
      this.deltaHandlers.add(handlers);
    }

    const requestRefCount = this.requestRefCounts.get(key) ?? 0;
    this.requestRefCounts.set(key, requestRefCount + 1);
    if (requestRefCount === 0) {
      try {
        await this.subscribeChain(effectiveUnderlying, request.expiry, matching);
      } catch (error: unknown) {
        const rolledBackHandlerRefCount = (this.handlerRefCounts.get(handlers) ?? 1) - 1;
        if (rolledBackHandlerRefCount <= 0) {
          this.handlerRefCounts.delete(handlers);
          this.deltaHandlers.delete(handlers);
        } else {
          this.handlerRefCounts.set(handlers, rolledBackHandlerRefCount);
        }
        this.requestRefCounts.delete(key);
        this.releaseDeltaChains(deltaChainKeys);
        throw error;
      }
    }

    let released = false;

    return async () => {
      if (released) return;
      released = true;
      this.releaseDeltaChains(deltaChainKeys);

      const nextHandlerRefCount = (this.handlerRefCounts.get(handlers) ?? 1) - 1;
      if (nextHandlerRefCount <= 0) {
        this.handlerRefCounts.delete(handlers);
        this.deltaHandlers.delete(handlers);
      } else {
        this.handlerRefCounts.set(handlers, nextHandlerRefCount);
      }

      const nextRequestRefCount = (this.requestRefCounts.get(key) ?? 1) - 1;
      if (nextRequestRefCount <= 0) {
        this.requestRefCounts.delete(key);
        if (this.pinnedChainKeys.has(key)) return;
        await this.unsubscribeChain(effectiveUnderlying, request.expiry, matching);
        return;
      }

      this.requestRefCounts.set(key, nextRequestRefCount);
    };
  }

  protected retainDeltaChains(keys: string[]): void {
    for (const key of keys) {
      this.deltaChainRefCounts.set(key, (this.deltaChainRefCounts.get(key) ?? 0) + 1);
    }
  }

  private releaseDeltaChains(keys: string[]): void {
    for (const key of keys) {
      const next = (this.deltaChainRefCounts.get(key) ?? 1) - 1;
      if (next <= 0) this.deltaChainRefCounts.delete(key);
      else this.deltaChainRefCounts.set(key, next);
    }
  }

  /** Remove a handler without tearing down venue subscriptions. */
  removeDeltaHandler(handlers: StreamHandlers): void {
    this.handlerRefCounts.delete(handlers);
    this.deltaHandlers.delete(handlers);
  }

  protected activeRequestsForUnderlying(underlying: string): number {
    let count = 0;
    for (const [key, refCount] of this.requestRefCounts) {
      if (refCount <= 0) continue;
      const [requestUnderlying] = key.split(':');
      if (requestUnderlying === underlying) {
        count += refCount;
      }
    }
    return count;
  }

  async dispose(): Promise<void> {
    this.stopBaseTimers();
    await this.unsubscribeAll();
  }

  /** Venue `dispose()` overrides that skip `super.dispose()` must call this. */
  protected stopBaseTimers(): void {
    if (this.feedWatchdogTimer != null) {
      clearInterval(this.feedWatchdogTimer);
      this.feedWatchdogTimer = null;
    }
    if (this.surfaceCoverageTimer != null) {
      clearInterval(this.surfaceCoverageTimer);
      this.surfaceCoverageTimer = null;
    }
    this.pinnedChainKeys.clear();
  }

  getFeedDiagnostics(): {
    connected: boolean;
    lastActivityAt: number;
    reconnectAttempts: number;
    rateLimitUntil: number;
  } | null {
    const snap = this.getFeedConnectionSnapshot();
    if (snap == null) return null;
    return {
      connected: snap.connected,
      lastActivityAt: snap.lastActivityAt,
      reconnectAttempts: 0,
      rateLimitUntil: 0,
    };
  }

  protected shouldWatchFeed(): boolean {
    return this.marketsLoaded;
  }

  protected getFeedConnectionSnapshot(): FeedConnectionSnapshot | null {
    return null;
  }

  protected restartFeedFromWatchdog(): void {}

  // ── internal helpers ──────────────────────────────────────────

  protected deltaHandlers = new Set<StreamHandlers>();
  private quoteRecorders = new Set<QuoteRecorder>();

  /**
   * Register a recorder that observes every mark-price update emitted by this
   * adapter. Used to feed the cross-venue MarkHistoryBuffer for venues without
   * a REST mark-history endpoint (Derive). Returns an unsubscribe handle.
   */
  addQuoteRecorder(recorder: QuoteRecorder): () => void {
    this.quoteRecorders.add(recorder);
    return () => {
      this.quoteRecorders.delete(recorder);
    };
  }

  /** Broadcast venue connection state to all registered handlers. */
  protected emitStatus(
    state: VenueConnectionState,
    message?: string,
    health?: VenueStatus['health'],
  ): void {
    const status: VenueStatus = { venue: this.venue, state, ts: Date.now() };
    if (message != null) status.message = message;
    if (health != null) status.health = health;
    if (health != null) this.lastExchangeHealth = status;
    for (const h of this.deltaHandlers) {
      h.onStatus(status);
    }
  }

  protected emitQuoteUpdate(
    exchangeSymbol: string,
    quote: LiveQuote,
    options?: QuoteEmitOptions,
  ): void {
    this.emitQuoteUpdates([{ exchangeSymbol, quote }], options);
  }

  protected emitQuoteUpdates(
    updates: Array<{ exchangeSymbol: string; quote: LiveQuote }>,
    options: QuoteEmitOptions = {},
  ): void {
    const deltas: VenueDelta[] = [];
    if (updates.length > 0 && options.live !== false) this.lastQuoteAt = Date.now();

    for (const update of updates) {
      if (Date.now() > this.lastWatchdogReconnectAt) {
        this.lastWatchdogReconnectAt = 0;
      }

      this.quoteStore.set(update.exchangeSymbol, update.quote);

      if (this.quoteRecorders.size > 0) {
        const event: QuoteRecorderEvent = {
          venue: this.venue,
          exchangeSymbol: update.exchangeSymbol,
          ts: update.quote.timestamp,
          markPrice: update.quote.markPrice,
        };
        const instrument = this.instrumentMap.get(update.exchangeSymbol);
        if (
          instrument &&
          update.quote.openInterest != null &&
          update.quote.openInterestTimestamp != null
        ) {
          event.openInterest = {
            value: update.quote.openInterest * (instrument.contractSize ?? 1),
            timestamp: update.quote.openInterestTimestamp,
            underlying: instrument.base,
            timing: update.quote.openInterestTiming ?? 'sampled',
          };
        }
        for (const recorder of this.quoteRecorders) {
          try {
            recorder(event);
          } catch (err: unknown) {
            recorderLog.warn(
              { venue: event.venue, exchangeSymbol: event.exchangeSymbol, err: String(err) },
              'quote recorder threw — continuing fanout',
            );
          }
        }
      }

      if (this.deltaHandlers.size === 0) continue;

      const inst = this.instrumentMap.get(update.exchangeSymbol);
      if (!inst) continue;
      if (!this.deltaChainRefCounts.has(`${inst.base}:${inst.expiry}`)) continue;

      deltas.push({
        venue: this.venue,
        symbol: inst.symbol,
        ts: update.quote.timestamp,
        quote: {
          bid: this.executionPrice(update.quote.bidPrice, inst),
          ask: this.executionPrice(update.quote.askPrice, inst),
          mark: this.executionPrice(update.quote.markPrice, inst),
          bidSize: update.quote.bidSize,
          askSize: update.quote.askSize,
          underlyingPriceUsd: update.quote.underlyingPrice,
          indexPriceUsd: update.quote.indexPrice,
          volume24h: update.quote.volume24h,
          openInterest: update.quote.openInterest,
          openInterestUsd: this.normalizeOpenInterestUsd(
            inst,
            update.quote.openInterest,
            update.quote.openInterestUsd,
            update.quote.underlyingPrice,
          ),
          volume24hUsd: update.quote.volume24hUsd,
          estimatedFees: this.estimateFees(
            inst,
            this.normPricePerBase(update.quote.markPrice, inst),
            update.quote.underlyingPrice,
          ),
          estimatedBidFees: this.estimateFees(
            inst,
            this.normPricePerBase(update.quote.bidPrice, inst),
            update.quote.underlyingPrice,
          ),
          estimatedAskFees: this.estimateFees(
            inst,
            this.normPricePerBase(update.quote.askPrice, inst),
            update.quote.underlyingPrice,
          ),
          timestamp: update.quote.timestamp,
          source: 'ws',
        },
        greeks: update.quote.greeks,
      });
    }

    if (deltas.length === 0) return;

    for (const h of this.deltaHandlers) {
      h.onDelta(deltas);
    }
  }

  private startFeedWatchdog(): void {
    if (this.feedWatchdogTimer != null) {
      clearInterval(this.feedWatchdogTimer);
    }

    this.feedWatchdogTimer = setInterval(() => {
      this.checkFeedLiveness();
    }, FEED_WATCHDOG_INTERVAL_MS);
  }

  private checkFeedLiveness(): void {
    if (!this.shouldWatchFeed()) return;

    const snapshot = this.getFeedConnectionSnapshot();
    if (snapshot == null || !snapshot.connected || snapshot.lastActivityAt <= 0) return;

    const now = Date.now();
    const staleMs = now - snapshot.lastActivityAt;
    if (staleMs >= this.feedStalenessThresholdMs) {
      if (snapshot.lastActivityAt <= this.lastWatchdogReconnectAt) return;

      this.lastWatchdogReconnectAt = now;
      recorderLog.error(
        { venue: this.venue, staleMs, thresholdMs: this.feedStalenessThresholdMs },
        'feed stale, forcing reconnect',
      );
      this.emitStatus('reconnecting', `feed stale after ${Math.round(staleMs / 1000)}s`);
      this.restartFeedFromWatchdog();
      return;
    }

    this.checkQuoteLiveness(snapshot, now);
  }

  private checkQuoteLiveness(snapshot: FeedConnectionSnapshot, now: number): void {
    const thresholdMs = this.quoteStalenessThresholdMs;
    if (thresholdMs == null || !this.expectsQuoteFlow()) return;

    // A fresh connection or a recent restart gets a full window to resubscribe and deliver.
    const since = Math.max(this.lastQuoteAt, snapshot.connectedAt, this.lastQuoteWatchdogRestartAt);
    const quietMs = now - since;
    if (quietMs < thresholdMs) return;

    this.lastQuoteWatchdogRestartAt = now;
    recorderLog.error(
      {
        venue: this.venue,
        quietMs,
        lastQuoteAgeMs: now - this.lastQuoteAt,
        thresholdMs,
      },
      'socket alive but quotes stopped, forcing reconnect',
    );
    this.emitStatus('reconnecting', `no quotes for ${Math.round(quietMs / 1000)}s`);
    this.restartFeedFromWatchdog();
  }

  // Only venues that have delivered quotes before and still hold upstream subscriptions are
  // expected to keep streaming; an idle adapter with nothing subscribed is legitimately silent.
  private expectsQuoteFlow(): boolean {
    if (this.lastQuoteAt <= 0) return false;
    return (
      this.requestRefCounts.size > 0 || this.pinnedChainKeys.size > 0 || this.eagerExpiryCount > 0
    );
  }

  private freshQuote(
    exchangeSymbol: string,
    now: number,
    staleAtOrBefore: number,
  ): LiveQuote | null {
    const quote = this.quoteStore.get(exchangeSymbol);
    if (quote == null) return null;
    if (quote.timestamp <= 0 || now - quote.timestamp > this.quoteFreshnessMs) return null;
    if (quote.timestamp <= staleAtOrBefore) return null;
    return quote;
  }

  /**
   * Quotes timestamped at or before the returned instant are treated as stale; 0 disables the cut.
   * The last inbound frame of a dead socket approximates when it dropped.
   */
  protected disconnectedQuoteCutoff(now: number): number {
    const snapshot = this.getFeedConnectionSnapshot();
    if (snapshot == null || snapshot.connected || snapshot.lastActivityAt <= 0) return 0;
    if (now - snapshot.lastActivityAt < DISCONNECTED_QUOTE_GRACE_MS) return 0;
    return snapshot.lastActivityAt;
  }

  protected buildContract(
    inst: CachedInstrument,
    quote: LiveQuote | null,
  ): NormalizedOptionContract {
    const q = quote ?? this.emptyQuote();
    return {
      venue: this.venue,
      symbol: inst.symbol,
      exchangeSymbol: inst.exchangeSymbol,
      base: inst.base,
      settle: inst.settle,
      expiry: inst.expiry,
      expiryTs: inst.expirationTimestamp ?? null,
      strike: inst.strike,
      right: inst.right,
      inverse: inst.inverse,
      contractSize: inst.contractSize,
      contractMultiplierBase: inst.contractMultiplierBase ?? null,
      tickSize: inst.tickSize,
      minQty: inst.minQty,
      lotSize: inst.lotSize ?? null,
      minNotionalUsd: inst.minNotionalUsd ?? null,
      makerFee: inst.makerFee,
      takerFee: inst.takerFee,
      greeks: q.greeks,
      quote: {
        bid: this.executionPrice(q.bidPrice, inst),
        ask: this.executionPrice(q.askPrice, inst),
        mark: this.executionPrice(q.markPrice, inst),
        last: q.lastPrice != null ? this.executionPrice(q.lastPrice, inst) : null,
        bidSize: q.bidSize,
        askSize: q.askSize,
        underlyingPriceUsd: q.underlyingPrice,
        indexPriceUsd: q.indexPrice,
        volume24h: q.volume24h,
        openInterest: q.openInterest,
        openInterestUsd: this.normalizeOpenInterestUsd(
          inst,
          q.openInterest,
          q.openInterestUsd,
          q.underlyingPrice,
        ),
        volume24hUsd: q.volume24hUsd,
        estimatedFees: this.estimateFees(
          inst,
          this.normPricePerBase(q.markPrice, inst),
          q.underlyingPrice,
        ),
        estimatedBidFees: this.estimateFees(
          inst,
          this.normPricePerBase(q.bidPrice, inst),
          q.underlyingPrice,
        ),
        estimatedAskFees: this.estimateFees(
          inst,
          this.normPricePerBase(q.askPrice, inst),
          q.underlyingPrice,
        ),
        timestamp: q.timestamp,
        source: quote != null ? 'ws' : 'rest',
      },
    };
  }

  /**
   * Normalize a raw price to include USD equivalent.
   * Inverse venues (Deribit BTC/ETH, OKX BTC/ETH): premium in base asset, multiply by underlying.
   * Linear venues (Binance USDT, Bybit USDT/USDC, Derive USDC): raw === usd.
   */
  protected normPrice(raw: number | null, inst: CachedInstrument) {
    const currency = inst.inverse ? inst.base : inst.settle;
    if (raw == null) return { raw: null as null, rawCurrency: currency, usd: null as null };

    if (inst.inverse) {
      const underlyingPrice = this.quoteStore.get(inst.exchangeSymbol)?.underlyingPrice;
      const usd = underlyingPrice != null ? raw * underlyingPrice : null;
      return { raw, rawCurrency: currency, usd };
    }
    return { raw, rawCurrency: currency, usd: raw };
  }

  protected normPricePerBase(raw: number | null, inst: CachedInstrument): number | null {
    return this.normPrice(raw, inst).usd;
  }

  private executionPrice(raw: number | null, inst: CachedInstrument) {
    return {
      ...this.normPrice(raw, inst),
      usdPerBase: this.normPricePerBase(raw, inst),
    };
  }

  /**
   * Estimate per-contract fees using the venue's fee formula:
   *   fee = min(rate × underlyingPrice × contractSize, cap × optionPriceUsd × contractSize)
   *
   * The cap prevents absurdly high fees on cheap OTM options. For example,
   * without cap: 0.03% × $70K = $21 on a $5 option (420% of premium).
   * With 12.5% cap: 12.5% × $5 = $0.625.
   */
  protected normalizeOpenInterestUsd(
    inst: CachedInstrument,
    openInterestContracts: number | null,
    nativeOpenInterestUsd: number | null,
    underlyingPriceUsd: number | null,
  ): number | null {
    if (nativeOpenInterestUsd != null) return nativeOpenInterestUsd;
    if (openInterestContracts == null) return null;

    const contractSize = inst.contractSize ?? 1;
    const contractValueCurrency = (inst.contractValueCurrency ?? inst.base).toUpperCase();

    if (contractValueCurrency === inst.base.toUpperCase()) {
      return underlyingPriceUsd != null
        ? openInterestContracts * contractSize * underlyingPriceUsd
        : null;
    }

    if (
      contractValueCurrency === 'USD' ||
      contractValueCurrency === 'USDT' ||
      contractValueCurrency === 'USDC'
    ) {
      return openInterestContracts * contractSize;
    }

    return null;
  }

  protected estimateFees(
    inst: CachedInstrument,
    optionPriceUsd: number | null,
    underlyingPriceUsd: number | null,
  ): EstimatedFees | null {
    if (inst.makerFee == null || inst.takerFee == null) return null;
    if (underlyingPriceUsd == null || optionPriceUsd == null) return null;

    const size = inst.contractSize ?? 1;
    const cap = VENUE_FEE_CAP[this.venue];

    const makerBase = inst.makerFee * underlyingPriceUsd * size;
    const takerBase = inst.takerFee * underlyingPriceUsd * size;
    const capLimit = cap * optionPriceUsd * size;

    return {
      maker: Math.min(makerBase, capLimit),
      taker: Math.min(takerBase, capLimit),
    };
  }

  protected emptyQuote(): LiveQuote {
    return {
      bidPrice: null,
      askPrice: null,
      bidSize: null,
      askSize: null,
      markPrice: null,
      lastPrice: null,
      underlyingPrice: null,
      indexPrice: null,
      volume24h: null,
      openInterest: null,
      openInterestUsd: null,
      volume24hUsd: null,
      greeks: { ...EMPTY_GREEKS },
      timestamp: 0,
    };
  }

  protected removeCachedInstruments(
    predicate: (instrument: CachedInstrument) => boolean,
  ): CachedInstrument[] {
    const removed = this.instruments.filter(predicate);
    if (removed.length === 0) return removed;

    const removedExchangeSymbols = new Set(removed.map((instrument) => instrument.exchangeSymbol));
    const removedSymbols = new Set(removed.map((instrument) => instrument.symbol));

    this.instruments = this.instruments.filter(
      (instrument) => !removedExchangeSymbols.has(instrument.exchangeSymbol),
    );

    for (const exchangeSymbol of removedExchangeSymbols) {
      this.instrumentMap.delete(exchangeSymbol);
      this.quoteStore.delete(exchangeSymbol);
    }

    for (const symbol of removedSymbols) {
      this.symbolIndex.delete(symbol);
    }

    return removed;
  }

  // Prefer the venue-reported expiration timestamp so intraday 0DTE
  // (08:00 UTC) is removed right at the cutoff, not after the UTC date rolls.
  protected isExpiredInstrument(instrument: CachedInstrument, now = Date.now()): boolean {
    const ts = instrument.expirationTimestamp;
    if (ts != null && Number.isFinite(ts)) return ts <= now;
    const today = new Date(now).toISOString().slice(0, 10);
    return instrument.expiry < today;
  }

  protected sweepExpiredInstruments(now = Date.now()): CachedInstrument[] {
    return this.removeCachedInstruments((instrument) => this.isExpiredInstrument(instrument, now));
  }

  // ── symbol normalization ──────────────────────────────────────

  protected parseExpiry(raw: string): string {
    if (/^\d{6}$/.test(raw)) {
      return `20${raw.slice(0, 2)}-${raw.slice(2, 4)}-${raw.slice(4, 6)}`;
    }
    if (/^\d{8}$/.test(raw)) {
      return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
    }
    const m = raw.match(/^(\d{1,2})([A-Z]{3})(\d{2})$/);
    if (m) {
      const months: Record<string, string> = {
        JAN: '01',
        FEB: '02',
        MAR: '03',
        APR: '04',
        MAY: '05',
        JUN: '06',
        JUL: '07',
        AUG: '08',
        SEP: '09',
        OCT: '10',
        NOV: '11',
        DEC: '12',
      };
      return `20${m[3]!}-${months[m[2]!] ?? '01'}-${m[1]!.padStart(2, '0')}`;
    }
    if (/^\d{10,13}$/.test(raw)) {
      return new Date(Number(raw)).toISOString().slice(0, 10);
    }
    return raw;
  }

  /**
   * Canonical symbol: BASE/USD:SETTLE-YYMMDD-STRIKE-C/P
   * Quote is always USD for cross-venue matching, regardless of settle currency.
   */
  protected buildCanonicalSymbol(
    base: string,
    settle: string,
    expiry: string,
    strike: number,
    right: OptionRight,
  ): string {
    const yy = expiry.slice(2, 4);
    const mm = expiry.slice(5, 7);
    const dd = expiry.slice(8, 10);
    const rc = right === 'call' ? 'C' : 'P';
    return `${base}/USD:${settle}-${yy}${mm}${dd}-${strike}-${rc}`;
  }
}
