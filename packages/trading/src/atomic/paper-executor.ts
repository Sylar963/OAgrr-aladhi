import type { VenueId } from '@oggregator/core';
import type {
  InitializePaperAccountInput,
  InitializePaperAccountResult,
  PaperAccountTransaction,
  PaperAccountTransactionOptions,
  PaperAccountTransactionResult,
  PaperActor,
  PaperPositionRow,
  PaperTradeActivityRow,
  PaperTradeNoteRow,
  PaperTradePositionRow,
  PaperTradeRow,
  PaperTradingStore,
} from '@oggregator/db';
import {
  InsufficientMarginError,
  InvalidOrderError,
  MarginCheckUnavailableError,
  NoLiquidityError,
  TradingError,
} from '../book/errors.js';
import { type Fill, fillCashDelta } from '../book/fill.js';
import { newClientOrderId, newOrderId, type Order, type OrderLeg } from '../book/order.js';
import { computeSnapshot, instrumentKey } from '../book/pnl.js';
import { applyFillToPosition, type Position } from '../book/position.js';
import { buildSettlementFill } from '../desk/settle-expirations.js';
import type { PlannedFill } from '../adapters/paper-fill-engine.js';
import { toFillRow, toOrderRow } from '../adapters/postgres-order-repository.js';
import type { Clock } from '../gateways/clock.js';
import type { ApproximationMarginEngine } from '../risk/approximation-margin-engine.js';
import { spotKeyId } from '../risk/approximation-margin-engine.js';
import type { MarginEstimateInput } from '../risk/margin-engine.js';
import {
  PaperAccountMissingError,
  PaperConflictError,
  type PaperRetryReason,
  TradeFlatError,
  TradeNotFoundError,
} from './errors.js';
import {
  DEFAULT_FRESHNESS_POLICY,
  type ExecutionMarketGateway,
  type FreshnessPolicy,
  isFreshInput,
  type MarketInput,
  quoteKeyId,
} from './market-input.js';
import {
  residualQuantity,
  type SettlementCandidate,
  settlementCandidates,
} from './settlement-candidates.js';

export interface AccountTransactionsPort {
  readAccountVersion(accountId: string): Promise<string | null>;
  withAccountTransaction<T>(
    options: PaperAccountTransactionOptions,
    fn: (tx: PaperAccountTransaction) => Promise<T>,
  ): Promise<PaperAccountTransactionResult<T>>;
  initializeAccount(input: InitializePaperAccountInput): Promise<InitializePaperAccountResult>;
}

export type PaperReadPort = Pick<
  PaperTradingStore,
  'listPositions' | 'getTrade' | 'listTradePositions' | 'listTrades'
>;

export interface OrderPlanner {
  planOrder(order: Order, venueFilter: VenueId[]): Promise<PlannedFill[]>;
}

export interface AtomicPaperExecutorDeps {
  transactions: AccountTransactionsPort;
  reads: PaperReadPort;
  fillEngine: OrderPlanner;
  market: ExecutionMarketGateway;
  margin: ApproximationMarginEngine | null;
  clock: Clock;
  freshness?: FreshnessPolicy;
  maxAttempts?: number;
}

export type OrderLegInput = Omit<OrderLeg, 'index'>;

export interface CommittedOrder {
  order: Order;
  fills: Fill[];
  stateVersion: string;
}

export interface CommittedTradeTransition extends CommittedOrder {
  trade: PaperTradeRow;
  tradePositions: PaperTradePositionRow[];
  notes: PaperTradeNoteRow[];
  activities: PaperTradeActivityRow[];
}

export interface TradeOpenInput {
  label: string;
  strategyName: string;
  underlying: string;
  notes: Array<{ kind: PaperTradeNoteRow['kind']; content: string; tags: string[] }>;
}

export interface SettlementEvent {
  order: Order;
  fill: Fill;
  tradeId: string | null;
  activity: PaperTradeActivityRow;
  stateVersion: string;
}

export interface AtomicSettlementResult {
  events: SettlementEvent[];
  skipped: Array<{ underlying: string; expiry: string; reason: string }>;
}

interface MarginPlan {
  marks: Map<string, MarketInput | null>;
  spots: Map<string, MarketInput | null>;
}

interface OrderPlan {
  expectedVersion: string | 'any';
  order: Order;
  planned: PlannedFill[];
  margin: MarginPlan | null;
}

type CommitOutcome<R> =
  | { kind: 'filled'; value: R }
  | { kind: 'margin_rejected'; order: Order; error: InsufficientMarginError };

const RETRYABLE: ReadonlySet<string> = new Set([
  'version_conflict',
  'stale_input',
  'serialization',
  'deadlock',
  'lock_timeout',
]);

export class AtomicPaperExecutor {
  private readonly freshness: FreshnessPolicy;
  private readonly maxAttempts: number;

  constructor(private readonly deps: AtomicPaperExecutorDeps) {
    this.freshness = deps.freshness ?? DEFAULT_FRESHNESS_POLICY;
    this.maxAttempts = deps.maxAttempts ?? 3;
  }

  initializeAccount(input: InitializePaperAccountInput): Promise<InitializePaperAccountResult> {
    return this.deps.transactions.initializeAccount(input);
  }

  async placeOrder(input: {
    accountId: string;
    actor: PaperActor;
    legs: OrderLegInput[];
    venueFilter: VenueId[];
    clientOrderId?: string;
  }): Promise<CommittedOrder> {
    validateLegs(input.legs);
    return this.retry(async () => {
      const plan = await this.planOrder(input.accountId, input.legs, input.venueFilter, input.clientOrderId);
      const result = await this.commitOrder(input.accountId, input.actor, plan, async () => ({}));
      return { order: result.order, fills: result.fills, stateVersion: result.stateVersion };
    });
  }

  async openTrade(input: {
    accountId: string;
    actor: PaperActor;
    legs: OrderLegInput[];
    venueFilter: VenueId[];
    clientOrderId?: string;
    trade: TradeOpenInput;
    newTradeId: () => string;
    newNoteId: () => string;
  }): Promise<CommittedTradeTransition> {
    validateLegs(input.legs);
    return this.retry(async () => {
      const plan = await this.planOrder(input.accountId, input.legs, input.venueFilter, input.clientOrderId);
      const tradeId = input.newTradeId();
      return this.commitOrder(input.accountId, input.actor, plan, async (tx, order, fills, now) => {
        const trade: PaperTradeRow = {
          id: tradeId,
          accountId: input.accountId,
          underlying: input.trade.underlying,
          label: input.trade.label,
          strategyName: input.trade.strategyName,
          status: 'open',
          entrySpotUsd: average(fills.map((fill) => fill.underlyingSpotUsd)),
          openedAt: now,
          closedAt: null,
          createdAt: now,
        };
        await tx.insertTrade(trade);
        await tx.insertTradeOrder({ tradeId, orderId: order.id, intent: 'open', createdAt: now });
        const { positions, trade: synced } = await foldTrade(tx, trade, fills, []);
        const activities = [
          await tx.insertActivity({
            tradeId,
            kind: 'trade_opened',
            summary: `Opened ${trade.label}`,
            payload: { strategyName: trade.strategyName, orderId: order.id },
            ts: now,
          }),
          await tx.insertActivity({
            tradeId,
            kind: 'order_filled',
            summary: formatOrderSummary(order.legs),
            payload: { orderId: order.id, intent: 'open' },
            ts: now,
          }),
        ];
        const notes: PaperTradeNoteRow[] = [];
        for (const note of input.trade.notes) {
          const written = await writeNote(tx, tradeId, input.newNoteId(), note, now);
          notes.push(written.note);
          activities.push(written.activity);
        }
        return { trade: synced, tradePositions: positions, notes, activities };
      });
    });
  }

  async adjustTrade(input: {
    accountId: string;
    actor: PaperActor;
    tradeId: string;
    intent: 'close' | 'reduce';
    fraction: number;
  }): Promise<CommittedTradeTransition> {
    if (!(input.fraction > 0 && input.fraction <= 1)) {
      throw new InvalidOrderError('Reduce fraction must be in (0, 1]');
    }
    return this.retry(async () => {
      const snapshot = await this.stableSnapshot(input.accountId, async () => {
        const trade = await this.deps.reads.getTrade(input.tradeId);
        if (!trade || trade.accountId !== input.accountId) throw new TradeNotFoundError();
        return { trade, positions: await this.deps.reads.listTradePositions(input.tradeId) };
      });
      const legs = snapshot.state.positions
        .filter((pos) => pos.netQuantity !== 0)
        .map(
          (pos): OrderLegInput => ({
            side: pos.netQuantity > 0 ? 'sell' : 'buy',
            optionRight: pos.optionRight,
            underlying: pos.underlying,
            expiry: pos.expiry,
            strike: pos.strike,
            quantity: Math.abs(pos.netQuantity) * input.fraction,
            quantityUnit: 'base',
            preferredVenues: null,
          }),
        )
        .filter((leg) => leg.quantity > 0);
      if (legs.length === 0) throw new TradeFlatError();

      const plan = await this.planOrder(input.accountId, legs, [], undefined, snapshot.version);
      const { trade } = snapshot.state;
      return this.commitOrder(input.accountId, input.actor, plan, async (tx, order, fills, now) => {
        await tx.insertTradeOrder({ tradeId: trade.id, orderId: order.id, intent: input.intent, createdAt: now });
        const prior = await tx.listTradePositions(trade.id);
        const { positions, trade: synced, closed } = await foldTrade(tx, trade, fills, prior);
        const activities = [
          await tx.insertActivity({
            tradeId: trade.id,
            kind: input.intent === 'close' ? 'trade_closed_order' : 'trade_reduced',
            summary:
              input.intent === 'close'
                ? `Closed ${trade.label}`
                : `Reduced ${trade.label} by ${(input.fraction * 100).toFixed(0)}%`,
            payload: { orderId: order.id, fraction: input.fraction, intent: input.intent },
            ts: now,
          }),
        ];
        if (closed) {
          activities.push(
            await tx.insertActivity({
              tradeId: trade.id,
              kind: 'trade_closed',
              summary: `${trade.label} is fully closed`,
              payload: { orderId: order.id },
              ts: now,
            }),
          );
        }
        return { trade: synced, tradePositions: positions, notes: [], activities };
      });
    });
  }

  async addNote(input: {
    accountId: string;
    actor: PaperActor;
    tradeId: string;
    noteId: string;
    note: { kind: PaperTradeNoteRow['kind']; content: string; tags: string[] };
  }): Promise<{ trade: PaperTradeRow; note: PaperTradeNoteRow; activity: PaperTradeActivityRow }> {
    const owner = await this.deps.reads.getTrade(input.tradeId);
    if (!owner || owner.accountId !== input.accountId) throw new TradeNotFoundError();
    return this.retry(async () => {
      const result = await this.deps.transactions.withAccountTransaction(
        { accountId: input.accountId, expectedVersion: 'any', actor: input.actor },
        async (tx) => {
          const trade = await tx.getTrade(input.tradeId);
          if (!trade) throw new TradeNotFoundError();
          const written = await writeNote(tx, trade.id, input.noteId, input.note, this.deps.clock.now());
          return { trade, ...written };
        },
      );
      return unwrap(result).value;
    });
  }

  async closeAllPositions(input: {
    accountId: string;
    actor: PaperActor;
  }): Promise<CommittedOrder | null> {
    return this.retry(async () => {
      const snapshot = await this.stableSnapshot(input.accountId, () =>
        this.deps.reads.listPositions(input.accountId),
      );
      const legs = snapshot.state
        .filter((pos) => pos.netQuantity !== 0)
        .map(
          (pos): OrderLegInput => ({
            side: pos.netQuantity > 0 ? 'sell' : 'buy',
            optionRight: pos.optionRight,
            underlying: pos.underlying,
            expiry: pos.expiry,
            strike: pos.strike,
            quantity: Math.abs(pos.netQuantity),
            quantityUnit: 'base',
            preferredVenues: null,
          }),
        );
      if (legs.length === 0) return null;
      const plan = await this.planOrder(input.accountId, legs, [], undefined, snapshot.version);
      const result = await this.commitOrder(input.accountId, input.actor, plan, async () => ({}));
      return { order: result.order, fills: result.fills, stateVersion: result.stateVersion };
    });
  }

  async settleAccount(input: {
    accountId: string;
    actor: PaperActor;
    asOf: Date;
    resolveSpot: (underlying: string, expiry: string) => Promise<number | null>;
    attributionVenue: (instrument: SettlementCandidate['instrument']) => Promise<VenueId>;
  }): Promise<AtomicSettlementResult> {
    const accountPositions = await this.deps.reads.listPositions(input.accountId);
    const openTrades = await this.deps.reads.listTrades(input.accountId, 'open', 10_000);
    const tradeRows: Array<PaperTradePositionRow> = [];
    for (const trade of openTrades) {
      tradeRows.push(...(await this.deps.reads.listTradePositions(trade.id)));
    }
    const candidates = settlementCandidates(accountPositions, tradeRows, input.asOf);
    const events: SettlementEvent[] = [];
    const skipped: AtomicSettlementResult['skipped'] = [];
    const spots = new Map<string, number | null>();

    for (const candidate of candidates) {
      const { underlying, expiry } = candidate.instrument;
      const spotKey = `${underlying}|${expiry}`;
      if (!spots.has(spotKey)) spots.set(spotKey, await input.resolveSpot(underlying, expiry));
      const spot = spots.get(spotKey) ?? null;
      if (spot == null) {
        skipped.push({ underlying, expiry, reason: 'no_spot' });
        continue;
      }
      const venue = await input.attributionVenue(candidate.instrument);
      const event = await this.retry(() =>
        this.settleCandidate(input.accountId, input.actor, candidate, spot, venue),
      );
      if (event) events.push(event);
    }
    return { events, skipped };
  }

  private async settleCandidate(
    accountId: string,
    actor: PaperActor,
    candidate: SettlementCandidate,
    spot: number,
    venue: VenueId,
  ): Promise<SettlementEvent | null> {
    const expiryAt = new Date(`${candidate.instrument.expiry}T08:00:00.000Z`);
    const result = await this.deps.transactions.withAccountTransaction(
      { accountId, expectedVersion: 'any', actor },
      async (tx) => {
        const key = instrumentKey(candidate.instrument);
        const accountRows = await tx.listPositions();
        const accountRow = accountRows.find((row) => instrumentKey(row) === key) ?? null;
        let tradeId: string | null = null;
        let quantity: number;
        let basis: Position;

        if (candidate.kind === 'trade') {
          const trade = await tx.getTrade(candidate.tradeId);
          if (!trade || trade.status !== 'open') return null;
          const row = (await tx.listTradePositions(trade.id)).find(
            (pos) => instrumentKey(pos) === key,
          );
          if (!row || row.netQuantity === 0) return null;
          tradeId = trade.id;
          quantity = row.netQuantity;
          basis = tradeRowToPosition(accountId, row);
        } else {
          if (!accountRow) return null;
          const openTradeRows: PaperTradePositionRow[] = [];
          for (const trade of await tx.listTrades('open')) {
            openTradeRows.push(
              ...(await tx.listTradePositions(trade.id)).filter((pos) => instrumentKey(pos) === key),
            );
          }
          quantity = residualQuantity(accountRow.netQuantity, openTradeRows);
          if (quantity === 0) return null;
          basis = positionRowToPosition(accountRow);
        }

        const fill = buildSettlementFill({
          position: { ...basis, netQuantity: quantity },
          venue,
          settlementSpotUsd: spot,
          asOf: expiryAt,
        });
        if (!fill) return null;
        const order: Order = {
          id: fill.orderId,
          clientOrderId: newClientOrderId(),
          accountId,
          mode: 'paper',
          kind: 'market',
          status: 'filled',
          legs: [
            {
              index: 0,
              side: fill.side,
              optionRight: fill.optionRight,
              underlying: fill.underlying,
              expiry: fill.expiry,
              strike: fill.strike,
              quantity: fill.quantity,
              quantityUnit: 'base',
              preferredVenues: [fill.venue],
            },
          ],
          submittedAt: expiryAt,
          filledAt: expiryAt,
          rejectionReason: null,
          totalDebitUsd: -fillCashDelta(fill),
        };
        await writeOrderEconomics(tx, accountId, order, [fill], accountRows);

        let tradeClosed = false;
        if (tradeId) {
          const trade = (await tx.getTrade(tradeId))!;
          await tx.insertTradeOrder({ tradeId, orderId: order.id, intent: 'settlement', createdAt: expiryAt });
          const folded = await foldTrade(tx, trade, [fill], await tx.listTradePositions(tradeId));
          tradeClosed = folded.closed;
        }
        const settledLabel = `${fill.side === 'sell' ? '+' : '-'}${fill.quantity} ${fill.strike}${fill.optionRight === 'call' ? 'C' : 'P'} @ ${fill.priceUsd.toFixed(2)}`;
        const activity = await tx.insertActivity({
          tradeId,
          kind: 'trade_settled',
          summary: `Auto-settled ${settledLabel}`,
          payload: {
            orderId: order.id,
            fillId: fill.id,
            underlying: fill.underlying,
            expiry: fill.expiry,
            strike: fill.strike,
            optionRight: fill.optionRight,
            intrinsicUsd: fill.priceUsd,
            feesUsd: fill.feesUsd,
            settlementSpotUsd: fill.underlyingSpotUsd,
            tradeClosed,
          },
          ts: expiryAt,
        });
        return { order, fill, tradeId, activity };
      },
    );
    const committed = unwrap(result);
    return committed.value ? { ...committed.value, stateVersion: committed.stateVersion } : null;
  }

  private async retry<R>(attempt: () => Promise<R>): Promise<R> {
    let last: PaperConflictError | null = null;
    for (let i = 0; i < this.maxAttempts; i += 1) {
      try {
        return await attempt();
      } catch (err) {
        if (!(err instanceof PaperConflictError)) throw err;
        last = err;
      }
    }
    throw last ?? new PaperConflictError('version_conflict');
  }

  private async stableSnapshot<S>(
    accountId: string,
    read: () => Promise<S>,
  ): Promise<{ version: string; state: S }> {
    const before = await this.deps.transactions.readAccountVersion(accountId);
    if (before === null) throw new PaperAccountMissingError();
    const state = await read();
    const after = await this.deps.transactions.readAccountVersion(accountId);
    if (after !== before) throw new PaperConflictError('version_conflict');
    return { version: before, state };
  }

  private async planOrder(
    accountId: string,
    legInputs: OrderLegInput[],
    venueFilter: VenueId[],
    clientOrderId: string | undefined,
    stateVersion?: string,
  ): Promise<OrderPlan> {
    const legs: OrderLeg[] = legInputs.map((leg, index) => ({ ...leg, index, quantityUnit: 'base' }));
    const order: Order = {
      id: newOrderId(),
      clientOrderId: clientOrderId ?? newClientOrderId(),
      accountId,
      mode: 'paper',
      kind: 'market',
      status: 'accepted',
      legs,
      submittedAt: this.deps.clock.now(),
      filledAt: null,
      rejectionReason: null,
      totalDebitUsd: null,
    };

    let expectedVersion: string | 'any' = stateVersion ?? 'any';
    let margin: MarginPlan | null = null;
    if (this.deps.margin) {
      const snapshot = await this.stableSnapshot(accountId, () => this.deps.reads.listPositions(accountId));
      if (stateVersion !== undefined && snapshot.version !== stateVersion) {
        throw new PaperConflictError('version_conflict');
      }
      expectedVersion = snapshot.version;
      margin = await this.gatherMarginInputs(legs, snapshot.state.map(positionRowToPosition), venueFilter);
    }

    let planned: PlannedFill[];
    try {
      planned = await this.deps.fillEngine.planOrder(order, venueFilter);
    } catch (err) {
      if (err instanceof NoLiquidityError || err instanceof TradingError) throw err;
      throw new TradingError('Fill failed', 'FILL_FAILED');
    }
    return { expectedVersion, order, planned, margin };
  }

  private async gatherMarginInputs(
    legs: OrderLeg[],
    positions: Position[],
    venueFilter: VenueId[],
  ): Promise<MarginPlan> {
    const marks = new Map<string, MarketInput | null>();
    for (const pos of positions) {
      if (pos.netQuantity === 0) continue;
      const key = quoteKeyId(pos.key);
      if (!marks.has(key)) marks.set(key, await this.deps.market.markInput(pos.key));
    }
    const spots = new Map<string, MarketInput | null>();
    const margin = this.deps.margin!;
    for (const key of margin.requiredSpotKeys({
      prospectiveLegs: legs.map(toMarginLeg),
      existingPositions: positions,
    })) {
      const id = spotKeyId(key);
      if (!spots.has(id)) spots.set(id, await this.deps.market.spotInput(key, venueFilter));
    }
    for (const [id, input] of [...marks, ...spots]) {
      if (input && input.asOfMs == null) {
        throw new MarginCheckUnavailableError(
          `Cannot estimate margin: untimestamped market input ${id}`,
          -1,
          'untimestamped_input',
        );
      }
    }
    return { marks, spots };
  }

  private async commitOrder<E>(
    accountId: string,
    actor: PaperActor,
    plan: OrderPlan,
    extend: (tx: PaperAccountTransaction, order: Order, fills: Fill[], now: Date) => Promise<E>,
  ): Promise<CommittedOrder & E> {
    const result = await this.deps.transactions.withAccountTransaction(
      { accountId, expectedVersion: plan.expectedVersion, actor },
      async (tx): Promise<CommitOutcome<{ order: Order; fills: Fill[]; extra: E }>> => {
        const now = this.deps.clock.now();
        const decisionAtMs = now.getTime();
        for (const planned of plan.planned) {
          if (!isFreshInput(planned.quoteAsOfMs, decisionAtMs, this.freshness)) tx.abort('stale_input');
        }
        if (plan.margin) {
          for (const input of [...plan.margin.marks.values(), ...plan.margin.spots.values()]) {
            if (input && !isFreshInput(input.asOfMs, decisionAtMs, this.freshness)) {
              tx.abort('stale_input');
            }
          }
        }

        const accountRows = await tx.listPositions();
        if (plan.margin) {
          const rejection = await this.evaluateMargin(tx, plan, accountRows, now);
          if (rejection) {
            const rejected: Order = {
              ...plan.order,
              status: 'rejected',
              rejectionReason: rejection.message,
            };
            await tx.insertOrder(toOrderRow(rejected));
            return { kind: 'margin_rejected', order: rejected, error: rejection };
          }
        }

        const fills = plan.planned
          .map((planned) => planned.fill)
          .sort((a, b) => a.legIndex - b.legIndex || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const totalCash = fills.reduce((sum, fill) => sum + fillCashDelta(fill), 0);
        const order: Order = {
          ...plan.order,
          status: 'filled',
          filledAt: now,
          totalDebitUsd: -totalCash,
        };
        await writeOrderEconomics(tx, accountId, order, fills, accountRows);
        const extra = await extend(tx, order, fills, now);
        return { kind: 'filled', value: { order, fills, extra } };
      },
    );
    const committed = unwrap(result);
    if (committed.value.kind === 'margin_rejected') throw committed.value.error;
    const { order, fills, extra } = committed.value.value;
    return { order, fills, stateVersion: committed.stateVersion, ...extra };
  }

  private async evaluateMargin(
    tx: PaperAccountTransaction,
    plan: OrderPlan,
    accountRows: PaperPositionRow[],
    now: Date,
  ): Promise<InsufficientMarginError | null> {
    const margin = plan.margin!;
    const positions = accountRows.map(positionRowToPosition);
    const marks = new Map<string, number | null>();
    for (const pos of positions) {
      marks.set(instrumentKey(pos.key), margin.marks.get(quoteKeyId(pos.key))?.value ?? null);
    }
    const [cash, economics] = await Promise.all([tx.sumCashLedger(), tx.listFillEconomics()]);
    const equityUsd = computeSnapshot(positions, marks, cash, now, economics).equityUsd;
    const input: MarginEstimateInput = {
      prospectiveLegs: plan.order.legs.map(toMarginLeg),
      existingPositions: positions,
      equityUsd,
      venueFilter: [],
    };
    const estimate = this.deps.margin!.evaluate(
      input,
      (key) => margin.spots.get(spotKeyId(key))?.value ?? null,
    );
    if (estimate.ok) return null;
    return new InsufficientMarginError(
      estimate.reason ?? 'Margin requirement exceeded',
      estimate.requiredUsd,
      estimate.availableUsd,
      estimate.bufferUsd,
    );
  }
}

function unwrap<T>(
  result: PaperAccountTransactionResult<T>,
): { value: T; stateVersion: string } {
  if (result.status === 'committed') return { value: result.value, stateVersion: result.stateVersion };
  if (result.reason === 'account_missing') throw new PaperAccountMissingError();
  if (RETRYABLE.has(result.reason)) throw new PaperConflictError(result.reason as PaperRetryReason);
  throw new PaperConflictError('version_conflict');
}

async function writeOrderEconomics(
  tx: PaperAccountTransaction,
  accountId: string,
  order: Order,
  fills: Fill[],
  accountRows: PaperPositionRow[],
): Promise<void> {
  const byKey = new Map<string, Position>();
  for (const row of accountRows) byKey.set(instrumentKey(row), positionRowToPosition(row));
  const changed = new Set<string>();
  for (const fill of fills) {
    const key = instrumentKey(fill);
    const next = applyFillToPosition(byKey.get(key) ?? null, fill);
    byKey.set(key, { ...next, key: { ...next.key, accountId } });
    changed.add(key);
  }
  await tx.insertOrder(toOrderRow(order));
  await tx.insertFills(fills.map(toFillRow));
  await tx.upsertPositions([...changed].map((key) => positionToRow(byKey.get(key)!)));
  await tx.appendFillCash(
    fills.map((fill) => ({ fillId: fill.id, deltaUsd: fillCashDelta(fill), ts: fill.filledAt })),
  );
}

async function foldTrade(
  tx: PaperAccountTransaction,
  trade: PaperTradeRow,
  fills: Fill[],
  prior: PaperTradePositionRow[],
): Promise<{ positions: PaperTradePositionRow[]; trade: PaperTradeRow; closed: boolean }> {
  const byKey = new Map<string, PaperTradePositionRow>();
  for (const row of prior) byKey.set(instrumentKey(row), row);
  const changed = new Set<string>();
  for (const fill of fills) {
    const key = instrumentKey(fill);
    const current = byKey.get(key);
    const next = applyFillToPosition(current ? tradeRowToPosition(trade.accountId, current) : null, fill);
    byKey.set(key, {
      tradeId: trade.id,
      underlying: next.key.underlying,
      expiry: next.key.expiry,
      strike: next.key.strike,
      optionRight: next.key.optionRight,
      netQuantity: next.netQuantity,
      avgEntryPriceUsd: next.avgEntryPriceUsd,
      avgEntryIv: next.avgEntryIv,
      realizedPnlUsd: next.realizedPnlUsd,
      openedAt: next.openedAt,
      lastFillAt: next.lastFillAt,
    });
    changed.add(key);
  }
  await tx.upsertTradePositions([...changed].map((key) => byKey.get(key)!));

  const positions = [...byKey.values()];
  const allFlat = positions.length > 0 && positions.every((row) => row.netQuantity === 0);
  const latestTs = positions.reduce<Date | null>(
    (latest, row) => (!latest || row.lastFillAt > latest ? row.lastFillAt : latest),
    trade.closedAt,
  );
  const status: PaperTradeRow['status'] = allFlat ? 'closed' : 'open';
  const closedAt = allFlat ? latestTs : null;
  let synced = trade;
  if (trade.status !== status || !sameDate(trade.closedAt, closedAt)) {
    synced = { ...trade, status, closedAt };
    await tx.updateTrade(synced);
  }
  return { positions, trade: synced, closed: allFlat };
}

async function writeNote(
  tx: PaperAccountTransaction,
  tradeId: string,
  noteId: string,
  note: { kind: PaperTradeNoteRow['kind']; content: string; tags: string[] },
  createdAt: Date,
): Promise<{ note: PaperTradeNoteRow; activity: PaperTradeActivityRow }> {
  const content = note.content.trim();
  const written = await tx.insertTradeNote({
    id: noteId,
    tradeId,
    kind: note.kind,
    content,
    tags: note.tags,
    createdAt,
  });
  const activity = await tx.insertActivity({
    tradeId,
    kind: 'note_added',
    summary: `${note.kind.charAt(0).toUpperCase()}${note.kind.slice(1)} note added`,
    payload: { kind: note.kind, preview: note.content.slice(0, 160) },
    ts: createdAt,
  });
  return { note: written, activity };
}

function validateLegs(legs: OrderLegInput[]): void {
  if (legs.length === 0) throw new InvalidOrderError('Order must have at least one leg');
  legs.forEach((leg, idx) => {
    if (leg.quantityUnit !== 'base') {
      throw new InvalidOrderError(`Leg quantity unit must be base (leg ${idx})`);
    }
    if (!Number.isFinite(leg.quantity) || leg.quantity <= 0) {
      throw new InvalidOrderError(`Leg quantity must be positive (leg ${idx})`);
    }
  });
}

function toMarginLeg(leg: OrderLeg): MarginEstimateInput['prospectiveLegs'][number] {
  return {
    index: leg.index,
    side: leg.side,
    optionRight: leg.optionRight,
    underlying: leg.underlying,
    expiry: leg.expiry,
    strike: leg.strike,
    quantity: leg.quantity,
    preferredVenues: leg.preferredVenues,
  };
}

function positionRowToPosition(row: PaperPositionRow): Position {
  return {
    key: {
      accountId: row.accountId,
      underlying: row.underlying,
      expiry: row.expiry,
      strike: row.strike,
      optionRight: row.optionRight,
    },
    netQuantity: row.netQuantity,
    quantityUnit: 'base',
    avgEntryPriceUsd: row.avgEntryPriceUsd,
    avgEntryIv: row.avgEntryIv ?? null,
    realizedPnlUsd: row.realizedPnlUsd,
    openedAt: row.openedAt,
    lastFillAt: row.lastFillAt,
  };
}

function positionToRow(pos: Position): PaperPositionRow {
  return {
    accountId: pos.key.accountId,
    underlying: pos.key.underlying,
    expiry: pos.key.expiry,
    strike: pos.key.strike,
    optionRight: pos.key.optionRight,
    netQuantity: pos.netQuantity,
    avgEntryPriceUsd: pos.avgEntryPriceUsd,
    avgEntryIv: pos.avgEntryIv,
    realizedPnlUsd: pos.realizedPnlUsd,
    openedAt: pos.openedAt,
    lastFillAt: pos.lastFillAt,
  };
}

function tradeRowToPosition(accountId: string, row: PaperTradePositionRow): Position {
  return {
    key: {
      accountId,
      underlying: row.underlying,
      expiry: row.expiry,
      strike: row.strike,
      optionRight: row.optionRight,
    },
    netQuantity: row.netQuantity,
    quantityUnit: 'base',
    avgEntryPriceUsd: row.avgEntryPriceUsd,
    avgEntryIv: row.avgEntryIv ?? null,
    realizedPnlUsd: row.realizedPnlUsd,
    openedAt: row.openedAt,
    lastFillAt: row.lastFillAt,
  };
}

function average(values: Array<number | null | undefined>): number | null {
  const present = values.filter((v): v is number => v != null);
  if (present.length === 0) return null;
  return present.reduce((sum, v) => sum + v, 0) / present.length;
}

function sameDate(left: Date | null, right: Date | null): boolean {
  if (left === null || right === null) return left === right;
  return left.getTime() === right.getTime();
}

function formatOrderSummary(legs: OrderLeg[]): string {
  return legs
    .map(
      (leg) =>
        `${leg.side === 'buy' ? '+' : '-'}${leg.quantity} ${leg.strike}${leg.optionRight === 'call' ? 'C' : 'P'}`,
    )
    .join(' / ');
}
