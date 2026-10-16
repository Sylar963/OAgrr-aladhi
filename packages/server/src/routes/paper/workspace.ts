import type {
  CreatePaperTradeNoteRequest,
  CreatePaperTradeRequest,
  PaperFillDto,
  PaperOverviewDto,
  PaperRiskDto,
  PaperTradeDetailDto,
  PaperTradeLegDto,
  PaperTradeOrderLinkDto,
  PaperTradeSummaryDto,
  PlaceOrderRequest,
} from '@oggregator/protocol';
import { VENUE_IDS, type VenueId } from '@oggregator/core';
import type {
  PaperActor,
  PaperFillRow,
  PaperTradeActivityRow,
  PaperTradePositionRow,
  PaperTradeRow,
} from '@oggregator/db';
import type { EnrichedChainResponse, VenueQuote } from '@oggregator/protocol';
import type {
  CommittedTradeTransition,
  Fill,
  FillEconomics,
  Order,
  OrderLegInput,
  Position,
  TradeOpenInput,
} from '@oggregator/trading';
import {
  DEFAULT_ACCOUNT_ID,
  aggregateFillEconomics,
  computePositionPnl,
  fillCashDelta,
} from '@oggregator/trading';
import { chainEngines } from '../../chain-engines.js';
import {
  orderRepository,
  paperTradingStore,
  pnlService,
  requireAtomicPaperExecutor,
} from '../../trading-services.js';
import { activityToDto, fillToDto, orderToDto, tradeNoteToDto } from './mappers.js';
import { paperEvents } from './events.js';
import { assertPaperWritesAllowed } from '../../paper-write-gate.js';
import type { AuthenticatedUser } from '../../user-service.js';

type TradeIntent = 'open' | 'add' | 'reduce' | 'close' | 'roll';

const DEFAULT_LIMIT = 100;

function getAccountId(user?: AuthenticatedUser): string {
  return user?.accountId ?? DEFAULT_ACCOUNT_ID;
}

export interface TradeCommandResult {
  trade: PaperTradeDetailDto;
  order: Order;
  fills: Fill[];
  activities: PaperTradeActivityRow[];
}

interface LegMarketData {
  markPriceUsd: number | null;
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  markIv: number | null;
  underlyingPriceUsd: number | null;
  marketSourceVenue: string | null;
  marketSourceLabel: string;
}

export async function createTrade(
  input: CreatePaperTradeRequest,
  accountId: string,
  actor: PaperActor,
): Promise<TradeCommandResult> {
  assertPaperWritesAllowed(accountId);
  const strategyName = input.strategyName?.trim() || `Custom (${input.order.legs.length} legs)`;
  const label = input.label?.trim() || strategyName;
  const notes: TradeOpenInput['notes'] = [];
  if (input.thesis?.trim()) notes.push({ kind: 'thesis', content: input.thesis, tags: [] });
  if (input.invalidation?.trim()) {
    notes.push({ kind: 'invalidation', content: input.invalidation, tags: [] });
  }
  const committed = await requireAtomicPaperExecutor().openTrade({
    accountId,
    actor,
    legs: toLegInputs(input.order),
    venueFilter: input.order.venueFilter,
    ...(input.order.clientOrderId ? { clientOrderId: input.order.clientOrderId } : {}),
    trade: {
      label,
      strategyName,
      underlying: input.order.legs[0]?.underlying ?? 'UNKNOWN',
      notes,
    },
    newTradeId: () => newEntityId('trd'),
    newNoteId: () => newEntityId('ptn'),
  });
  return committedTradeResult(committed, accountId);
}

export async function listTradeSummaries(
  status: 'open' | 'closed' | 'all',
  limit = DEFAULT_LIMIT,
  accountId?: string,
): Promise<PaperTradeSummaryDto[]> {
  const account = accountId ?? DEFAULT_ACCOUNT_ID;
  const trades = await paperTradingStore.listTrades(account, status, limit);
  const cache = new Map<string, EnrichedChainResponse | null>();
  const summaries = await Promise.all(trades.map((trade) => buildTradeSummary(trade, cache)));
  return summaries;
}

export async function getTradeDetailOrThrow(tradeId: string, accountId?: string): Promise<PaperTradeDetailDto> {
  const trade = await paperTradingStore.getTrade(tradeId);
  if (!trade) {
    throw new Error('Trade not found');
  }
  if (accountId && trade.accountId !== accountId) {
    throw new Error('Trade not found');
  }
  return buildTradeDetail(trade, new Map<string, EnrichedChainResponse | null>());
}

export async function listTradeActivities(limit = DEFAULT_LIMIT, tradeId?: string, accountId?: string) {
  const account = accountId ?? DEFAULT_ACCOUNT_ID;
  const rows = await paperTradingStore.listTradeActivities(account, limit, tradeId);
  return rows.map(activityToDto);
}

export async function listTradeFills(limit = DEFAULT_LIMIT, tradeId?: string, accountId?: string): Promise<PaperFillDto[]> {
  const account = accountId ?? DEFAULT_ACCOUNT_ID;
  const fills = await orderRepository.listFills(account, Math.max(limit, 500));
  if (!tradeId) {
    return fills.slice(0, limit).map(fillToDto);
  }
  const linked = await paperTradingStore.listTradeOrders(tradeId);
  const orderIds = new Set(linked.map((row) => row.orderId));
  return fills
    .filter((fill) => orderIds.has(fill.orderId))
    .slice(0, limit)
    .map(fillToDto);
}

export async function addTradeNote(
  tradeId: string,
  request: CreatePaperTradeNoteRequest,
  accountId: string,
  actor: PaperActor,
): Promise<{ trade: PaperTradeDetailDto; activities: PaperTradeActivityRow[] }> {
  assertPaperWritesAllowed(accountId);
  const committed = await requireAtomicPaperExecutor().addNote({
    accountId,
    actor,
    tradeId,
    noteId: newEntityId('ptn'),
    note: { kind: request.kind, content: request.content, tags: request.tags },
  });
  return {
    trade: await committedTradeDetail(committed.trade.id, accountId),
    activities: [committed.activity],
  };
}

export async function closeTrade(
  tradeId: string,
  accountId: string,
  actor: PaperActor,
): Promise<TradeCommandResult> {
  return executeTradeAction(tradeId, 'close', 1, accountId, actor);
}

export async function reduceTrade(
  tradeId: string,
  fraction: number,
  accountId: string,
  actor: PaperActor,
): Promise<TradeCommandResult> {
  return executeTradeAction(tradeId, 'reduce', fraction, accountId, actor);
}

export async function getPaperOverview(accountId?: string): Promise<PaperOverviewDto> {
  const account = accountId ?? DEFAULT_ACCOUNT_ID;
  const pnl = await pnlService.snapshot(account);
  const [openTrades, closedTrades] = await Promise.all([
    paperTradingStore.listTrades(account, 'open', 500),
    paperTradingStore.listTrades(account, 'closed', 500),
  ]);
  const cache = new Map<string, EnrichedChainResponse | null>();
  const openSummaries = await Promise.all(openTrades.map((trade) => buildTradeSummary(trade, cache)));
  return {
    pnl: {
      cashUsd: pnl.cashUsd,
      realizedUsd: pnl.realizedUsd,
      unrealizedUsd: pnl.unrealizedUsd,
      feesUsd: pnl.feesUsd,
      totalUsd: pnl.totalUsd,
      equityUsd: pnl.equityUsd,
      generatedAt: pnl.generatedAt.toISOString(),
    },
    risk: sumRisk(openSummaries.map((trade) => trade.risk)),
    openTradeCount: openTrades.length,
    closedTradeCount: closedTrades.length,
  };
}

async function executeTradeAction(
  tradeId: string,
  intent: 'close' | 'reduce',
  fraction: number,
  accountId: string,
  actor: PaperActor,
): Promise<TradeCommandResult> {
  assertPaperWritesAllowed(accountId);
  const committed = await requireAtomicPaperExecutor().adjustTrade({
    accountId,
    actor,
    tradeId,
    intent,
    fraction,
  });
  return committedTradeResult(committed, accountId);
}

async function committedTradeResult(
  committed: CommittedTradeTransition,
  accountId: string,
): Promise<TradeCommandResult> {
  return {
    trade: await committedTradeDetail(committed.trade.id, accountId),
    order: committed.order,
    fills: committed.fills,
    activities: committed.activities,
  };
}

// The transition is already durable here; a read failure must surface as
// "committed" so callers never resubmit the economics.
async function committedTradeDetail(tradeId: string, accountId: string): Promise<PaperTradeDetailDto> {
  try {
    return await getTradeDetailOrThrow(tradeId, accountId);
  } catch (err) {
    throw new CommittedReadError(err);
  }
}

export class CommittedReadError extends Error {
  constructor(readonly causeError: unknown) {
    super('Paper command committed; reload to see the result');
    this.name = 'CommittedReadError';
  }
}

function toLegInputs(request: PlaceOrderRequest): OrderLegInput[] {
  return request.legs.map((leg) => ({
    side: leg.side,
    optionRight: leg.optionRight,
    underlying: leg.underlying,
    expiry: leg.expiry,
    strike: leg.strike,
    quantity: leg.quantity,
    quantityUnit: 'base',
    preferredVenues: leg.preferredVenues ?? null,
  }));
}

async function buildTradeSummary(
  trade: PaperTradeRow,
  cache: Map<string, EnrichedChainResponse | null>,
): Promise<PaperTradeSummaryDto> {
  const detail = await buildTradeDetail(trade, cache, { includeActivity: false, includeNotes: false });
  const { legs, orders, fills, notes, activity, ...summary } = detail;
  void orders;
  void fills;
  void notes;
  void activity;
  return summary;
}

async function buildTradeDetail(
  trade: PaperTradeRow,
  cache: Map<string, EnrichedChainResponse | null>,
  options?: { includeActivity?: boolean; includeNotes?: boolean },
): Promise<PaperTradeDetailDto> {
  const includeActivity = options?.includeActivity ?? true;
  const includeNotes = options?.includeNotes ?? true;
  const [tradePositions, linkedOrders, notes, activity, tradeFills] = await Promise.all([
    paperTradingStore.listTradePositions(trade.id),
    paperTradingStore.listTradeOrders(trade.id),
    includeNotes ? paperTradingStore.listTradeNotes(trade.id) : Promise.resolve([]),
    includeActivity
      ? paperTradingStore.listTradeActivities(trade.accountId, 50, trade.id)
      : Promise.resolve([]),
    paperTradingStore.listTradeFills(trade.id),
  ]);
  const orders = await Promise.all(
    linkedOrders.map(async (row): Promise<PaperTradeOrderLinkDto | null> => {
      const order = await orderRepository.getOrder(row.orderId);
      if (!order) return null;
      return { intent: row.intent, order: orderToDto(order) };
    }),
  );
  const domainTradeFills = tradeFills.map(fillRowToFill);
  const fills = domainTradeFills.map(fillToDto);
  const legMarketVenues = latestFillVenueByContract(domainTradeFills);
  const economics = aggregateFillEconomics(domainTradeFills);
  const economicsByInstrument = new Map(economics.map((row) => [contractKey(row), row]));
  const legs = await enrichTradeLegs(
    tradePositions,
    cache,
    legMarketVenues,
    economicsByInstrument,
  );
  const realizedPnlUsd = legs.reduce((sum, leg) => sum + leg.realizedPnlUsd, 0);
  const unrealizedPnlUsd = legs.reduce((sum, leg) => sum + (leg.unrealizedPnlUsd ?? 0), 0);
  const totalPnlUsd = realizedPnlUsd + unrealizedPnlUsd;
  const feesUsd = economics.reduce((sum, row) => sum + row.feesUsd, 0);
  const netPremiumUsd = computeNetPremiumUsd(domainTradeFills);
  const currentSpotUsd = avg(
    legs
      .filter((leg) => leg.netQuantity !== 0)
      .map((leg) => leg.underlyingPriceUsd)
      .filter((value): value is number => value != null),
  );
  const risk = sumRisk([
    legs.reduce<PaperRiskDto>(
      (acc, leg) => ({
        delta: sumNullable(acc.delta, leg.delta, leg.netQuantity),
        gamma: sumNullable(acc.gamma, leg.gamma, leg.netQuantity),
        theta: sumNullable(acc.theta, leg.theta, leg.netQuantity),
        vega: sumNullable(acc.vega, leg.vega, leg.netQuantity),
      }),
      { delta: null, gamma: null, theta: null, vega: null },
    ),
  ]);

  return {
    id: trade.id,
    accountId: trade.accountId,
    underlying: trade.underlying,
    label: trade.label,
    strategyName: trade.strategyName,
    status: trade.status,
    entrySpotUsd: trade.entrySpotUsd,
    currentSpotUsd,
    openedAt: trade.openedAt.toISOString(),
    closedAt: trade.closedAt ? trade.closedAt.toISOString() : null,
    netPremiumUsd,
    realizedPnlUsd,
    unrealizedPnlUsd,
    totalPnlUsd,
    feesUsd,
    openLegs: legs.filter((leg) => leg.netQuantity !== 0).length,
    risk,
    legs,
    orders: orders.filter((order): order is PaperTradeOrderLinkDto => order != null),
    fills,
    notes: notes.map(tradeNoteToDto),
    activity: activity.map(activityToDto),
  };
}

async function enrichTradeLegs(
  rows: PaperTradePositionRow[],
  cache: Map<string, EnrichedChainResponse | null>,
  legMarketVenues: Map<string, VenueId>,
  economicsByInstrument: Map<string, FillEconomics>,
): Promise<PaperTradeLegDto[]> {
  return Promise.all(
    rows.map(async (row) => {
      const market = await getLegMarketData(row, cache, legMarketVenues.get(contractKey(row)) ?? null);
      const pnl = computePositionPnl(
        tradeRowToPosition(row),
        market.markPriceUsd,
        economicsByInstrument.get(contractKey(row)),
      );
      return {
        underlying: row.underlying,
        expiry: row.expiry,
        strike: row.strike,
        optionRight: row.optionRight,
        netQuantity: row.netQuantity,
        quantityUnit: 'base',
        avgEntryPriceUsd: row.avgEntryPriceUsd,
        realizedPnlUsd: pnl.realizedUsd,
        feesUsd: pnl.feesUsd,
        markPriceUsd: market.markPriceUsd,
        unrealizedPnlUsd: pnl.unrealizedUsd,
        totalPnlUsd: pnl.totalUsd,
        openedAt: row.openedAt.toISOString(),
        lastFillAt: row.lastFillAt.toISOString(),
        delta: market.delta,
        gamma: market.gamma,
        theta: market.theta,
        vega: market.vega,
        markIv: market.markIv,
        underlyingPriceUsd: market.underlyingPriceUsd,
        marketSourceVenue: market.marketSourceVenue,
        marketSourceLabel: market.marketSourceLabel,
      };
    }),
  );
}

async function getLegMarketData(
  row: PaperTradePositionRow,
  cache: Map<string, EnrichedChainResponse | null>,
  marketVenue: VenueId | null,
): Promise<LegMarketData> {
  if (marketVenue) {
    const venueSnapshot = await getSnapshot(row.underlying, row.expiry, cache, [marketVenue]);
    const venueQuote = venueSnapshot ? getVenueQuote(venueSnapshot, row, marketVenue) : null;
    if (venueQuote && hasQuoteData(venueQuote)) {
      return quoteToMarketData(
        venueQuote,
        venueSnapshot?.stats.forwardPriceUsd ?? venueSnapshot?.stats.indexPriceUsd ?? null,
        marketVenue,
        formatMarketSourceLabel(marketVenue),
      );
    }
  }

  const snapshot = await getSnapshot(row.underlying, row.expiry, cache, [...VENUE_IDS]);
  if (!snapshot) {
    return emptyMarketData(marketVenue);
  }
  const strike = snapshot.strikes.find((item) => item.strike === row.strike);
  if (!strike) {
    return {
      ...emptyMarketData(marketVenue),
      underlyingPriceUsd: snapshot.stats.forwardPriceUsd ?? snapshot.stats.indexPriceUsd,
    };
  }

  const side = row.optionRight === 'call' ? strike.call : strike.put;
  const quotes = Object.values(side.venues).filter((quote): quote is VenueQuote => quote != null);
  return {
    markPriceUsd: avg(quotes.map((quote) => quote.mid)),
    delta: avg(quotes.map((quote) => quote.delta)),
    gamma: avg(quotes.map((quote) => quote.gamma)),
    theta: avg(quotes.map((quote) => quote.theta)),
    vega: avg(quotes.map((quote) => quote.vega)),
    markIv: avg(quotes.map((quote) => quote.markIv)),
    underlyingPriceUsd: snapshot.stats.forwardPriceUsd ?? snapshot.stats.indexPriceUsd,
    marketSourceVenue: null,
    marketSourceLabel: 'Composite',
  };
}

async function getSnapshot(
  underlying: string,
  expiry: string,
  cache: Map<string, EnrichedChainResponse | null>,
  venues = [...VENUE_IDS],
): Promise<EnrichedChainResponse | null> {
  const key = `${underlying}:${expiry}:${[...venues].sort().join(',')}`;
  if (cache.has(key)) {
    return cache.get(key) ?? null;
  }
  try {
    const { runtime, release } = await chainEngines.acquire({
      underlying,
      expiry,
      venues,
    });
    try {
      const snapshot = await runtime.fetchSnapshotData();
      cache.set(key, snapshot);
      return snapshot;
    } finally {
      await release();
    }
  } catch {
    cache.set(key, null);
    return null;
  }
}

// Derived from fills (source of truth) rather than the persisted
// `orders.total_debit_usd`, which was poisoned by a pre-50d3733 fee-units bug
// and is not retroactively healed. Sign: positive = debit, negative = credit.
export function computeNetPremiumUsd(fills: Fill[]): number {
  return fills.reduce((sum, fill) => sum - fillCashDelta(fill), 0);
}

function fillRowToFill(row: PaperFillRow): Fill {
  return {
    id: row.id,
    orderId: row.orderId,
    legIndex: row.legIndex,
    venue: row.venue as VenueId,
    side: row.side,
    optionRight: row.optionRight,
    underlying: row.underlying,
    expiry: row.expiry,
    strike: row.strike,
    quantity: row.quantity,
    requestedQuantity: row.requestedQuantity,
    quantityUnit: row.quantityUnit,
    contractMultiplierBase: row.contractMultiplierBase,
    nativeQuantity: row.nativeQuantity,
    requestedNativeQuantity: row.requestedNativeQuantity,
    nativeMinQuantity: row.nativeMinQuantity,
    nativeQuantityStep: row.nativeQuantityStep,
    nativePriceTick: row.nativePriceTick,
    priceUsd: row.priceUsd,
    iv: null,
    feesUsd: row.feesUsd,
    slippageUsd: row.slippageUsd,
    partialFill: row.partialFill,
    benchmarkBidUsd: row.benchmarkBidUsd,
    benchmarkAskUsd: row.benchmarkAskUsd,
    benchmarkMidUsd: row.benchmarkMidUsd,
    underlyingSpotUsd: row.underlyingSpotUsd,
    source: row.source,
    filledAt: row.filledAt,
  };
}

function latestFillVenueByContract(fills: Fill[]): Map<string, VenueId> {
  const map = new Map<string, VenueId>();
  for (const fill of fills) {
    const key = contractKey(fill);
    if (!map.has(key)) {
      map.set(key, fill.venue);
    }
  }
  return map;
}

function contractKey(input: {
  underlying: string;
  expiry: string;
  strike: number;
  optionRight: 'call' | 'put';
}): string {
  return `${input.underlying}|${input.expiry}|${input.strike}|${input.optionRight}`;
}

function getVenueQuote(
  snapshot: EnrichedChainResponse,
  row: PaperTradePositionRow,
  venue: VenueId,
): VenueQuote | null {
  const strike = snapshot.strikes.find((item) => item.strike === row.strike);
  if (!strike) return null;
  const side = row.optionRight === 'call' ? strike.call : strike.put;
  return side.venues[venue] ?? null;
}

function hasQuoteData(quote: VenueQuote): boolean {
  return [quote.mid, quote.delta, quote.gamma, quote.theta, quote.vega, quote.markIv].some(
    (value) => value != null,
  );
}

function quoteToMarketData(
  quote: VenueQuote,
  underlyingPriceUsd: number | null,
  marketSourceVenue: VenueId,
  marketSourceLabel: string,
): LegMarketData {
  return {
    markPriceUsd: quote.mid,
    delta: quote.delta,
    gamma: quote.gamma,
    theta: quote.theta,
    vega: quote.vega,
    markIv: quote.markIv,
    underlyingPriceUsd,
    marketSourceVenue,
    marketSourceLabel,
  };
}

function emptyMarketData(marketVenue: VenueId | null): LegMarketData {
  return {
    markPriceUsd: null,
    delta: null,
    gamma: null,
    theta: null,
    vega: null,
    markIv: null,
    underlyingPriceUsd: null,
    marketSourceVenue: marketVenue,
    marketSourceLabel: marketVenue ? formatMarketSourceLabel(marketVenue) : 'Composite',
  };
}

function formatMarketSourceLabel(value: VenueId): string {
  return value.toUpperCase();
}

function tradeRowToPosition(row: PaperTradePositionRow): Position {
  return {
    key: {
      accountId: row.tradeId,
      underlying: row.underlying,
      expiry: row.expiry,
      strike: row.strike,
      optionRight: row.optionRight,
    },
    netQuantity: row.netQuantity,
    quantityUnit: 'base',
    avgEntryPriceUsd: row.avgEntryPriceUsd,
    avgEntryIv: row.avgEntryIv,
    realizedPnlUsd: row.realizedPnlUsd,
    openedAt: row.openedAt,
    lastFillAt: row.lastFillAt,
  };
}

function newEntityId(prefix: string): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

function avg(values: Array<number | null | undefined>): number | null {
  const nums = values.filter((value): value is number => value != null);
  if (nums.length === 0) return null;
  return nums.reduce((sum, value) => sum + value, 0) / nums.length;
}

function sumRisk(risks: PaperRiskDto[]): PaperRiskDto {
  return risks.reduce(
    (acc, risk) => ({
      delta: addMaybe(acc.delta, risk.delta),
      gamma: addMaybe(acc.gamma, risk.gamma),
      theta: addMaybe(acc.theta, risk.theta),
      vega: addMaybe(acc.vega, risk.vega),
    }),
    { delta: null, gamma: null, theta: null, vega: null },
  );
}

function addMaybe(left: number | null, right: number | null): number | null {
  if (left == null && right == null) return null;
  return (left ?? 0) + (right ?? 0);
}

function sumNullable(current: number | null, value: number | null, multiplier: number): number | null {
  if (value == null && current == null) return null;
  return (current ?? 0) + (value ?? 0) * multiplier;
}

function sameDate(left: Date | null, right: Date | null): boolean {
  if (left == null && right == null) return true;
  if (left == null || right == null) return false;
  return left.getTime() === right.getTime();
}

export interface SettlementRunResult {
  fillsCount: number;
  settledTradeIds: string[];
  skipped: Array<{ underlying: string; expiry: string; reason: string }>;
}

export interface SettlementResolvers {
  actor: PaperActor;
  resolveSpot: (underlying: string, expiry: string, asOf: Date) => Promise<number | null>;
  log: { warn: (obj: object, msg: string) => void; info: (obj: object, msg: string) => void };
}

// Settles expired legs through the atomic executor: one transaction per open
// trade leg plus any residual account quantity, each re-read under the account
// lock so concurrent scanners cannot settle the same quantity twice.
export async function settleExpiredPositionsForAccount(
  accountId: string,
  asOf: Date,
  resolvers: SettlementResolvers,
): Promise<SettlementRunResult> {
  assertPaperWritesAllowed(accountId);
  const result = await requireAtomicPaperExecutor().settleAccount({
    accountId,
    actor: resolvers.actor,
    asOf,
    resolveSpot: (underlying, expiry) => resolvers.resolveSpot(underlying, expiry, asOf),
    attributionVenue: (instrument) => pickAttributionVenue(accountId, instrument),
  });

  const settledTradeIds = new Set<string>();
  for (const event of result.events) {
    if (event.tradeId) settledTradeIds.add(event.tradeId);
    paperEvents.emitOrder(orderToDto(event.order), [fillToDto(event.fill)]);
    paperEvents.emitActivity(accountId, activityToDto(event.activity));
  }
  for (const tradeId of settledTradeIds) {
    try {
      paperEvents.emitTrade(await getTradeDetailOrThrow(tradeId, accountId));
    } catch (err: unknown) {
      resolvers.log.warn({ err: String(err), tradeId }, 'failed to emit settled trade detail');
    }
  }
  return {
    fillsCount: result.events.length,
    settledTradeIds: [...settledTradeIds],
    skipped: result.skipped,
  };
}

async function pickAttributionVenue(
  accountId: string,
  instrument: { underlying: string; expiry: string; strike: number; optionRight: 'call' | 'put' },
): Promise<VenueId> {
  const fills = await orderRepository.listFills(accountId, 1_000);
  const match = fills.find(
    (f) =>
      f.underlying === instrument.underlying &&
      f.expiry === instrument.expiry &&
      f.strike === instrument.strike &&
      f.optionRight === instrument.optionRight,
  );
  return match?.venue ?? 'deribit';
}
