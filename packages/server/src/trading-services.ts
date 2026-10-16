import {
  NoopExchangePortfolioLedgerStore,
  NoopPaperTradingStore,
  PostgresExchangePortfolioLedgerStore,
  NoopUsersStore,
  NoopVenueCredentialsStore,
  type PaperAccountRow,
  type PaperTradingStore,
  PostgresPaperTradingStore,
  PostgresUsersStore,
  PostgresVenueCredentialsStore,
  type UsersStore,
} from '@oggregator/db';
import {
  ApproximationMarginEngine,
  DEFAULT_ACCOUNT_ID,
  DEFAULT_ACCOUNT_LABEL,
  DEFAULT_INITIAL_CASH_USD,
  type FillModel,
  type MarginEngine,
  NoopMarginEngine,
  OptimisticFillModel,
  OrderPlacementService,
  PaperFillEngine,
  PnlService,
  PostgresFillEconomicsRepository,
  PostgresOrderRepository,
  PostgresPositionRepository,
  RealisticFillModel,
  RuntimeQuoteProvider,
  SystemClock,
} from '@oggregator/trading';
import { chainEngines } from './chain-engines.js';
import { assertPaperWritesAllowed } from './paper-write-gate.js';

export const paperTradingStore: PaperTradingStore = process.env['DATABASE_URL']
  ? PostgresPaperTradingStore.fromConnectionString(process.env['DATABASE_URL'])
  : new NoopPaperTradingStore();

export const usersStore: UsersStore = process.env['DATABASE_URL']
  ? PostgresUsersStore.fromConnectionString(process.env['DATABASE_URL'])
  : new NoopUsersStore();

export const venueCredentialsStore = process.env['DATABASE_URL']
  ? PostgresVenueCredentialsStore.fromConnectionString(process.env['DATABASE_URL'])
  : new NoopVenueCredentialsStore();
export const exchangePortfolioLedgerStore = process.env['DATABASE_URL']
  ? PostgresExchangePortfolioLedgerStore.fromConnectionString(process.env['DATABASE_URL'])
  : new NoopExchangePortfolioLedgerStore();


const clock = new SystemClock();
const quoteProvider = new RuntimeQuoteProvider(chainEngines);
const orderRepository = new PostgresOrderRepository(paperTradingStore);
const positionRepository = new PostgresPositionRepository(paperTradingStore);
const fillEconomicsRepository = new PostgresFillEconomicsRepository(paperTradingStore);

// PAPER_FILL_MODE selects the slippage model. Default is 'realistic' so paper
// fills experience depth/spread degradation similar to live execution. Set
// PAPER_FILL_MODE=optimistic for the legacy infinite-depth behavior (useful
// when comparing strategy backtests against an idealized baseline).
const fillModeEnv = (process.env['PAPER_FILL_MODE'] ?? 'realistic').toLowerCase();
const fillModel: FillModel =
  fillModeEnv === 'optimistic' ? new OptimisticFillModel() : new RealisticFillModel();
const fillEngine = new PaperFillEngine(quoteProvider, clock, fillModel);

// PAPER_MARGIN_MODE selects the margin gate. Default 'noop' preserves current
// behavior (no margin check at order time). Setting it to 'approximation'
// enables the Reg-T-style single-leg formula in ApproximationMarginEngine.
// That mode is intentionally NOT venue-accurate; per-venue portfolio-margin
// rules will replace it once the formulas land in references/.
const marginModeEnv = (process.env['PAPER_MARGIN_MODE'] ?? 'noop').toLowerCase();
const marginEngine: MarginEngine =
  marginModeEnv === 'approximation'
    ? new ApproximationMarginEngine(quoteProvider)
    : new NoopMarginEngine();

export const pnlService = new PnlService(
  positionRepository,
  quoteProvider,
  clock,
  fillEconomicsRepository,
);

export const orderPlacementService = new OrderPlacementService(
  orderRepository,
  positionRepository,
  fillEngine,
  clock,
  { marginEngine, pnlService },
);

export { fillEconomicsRepository, orderRepository, positionRepository, quoteProvider };

let ensured = false;

export async function ensureDefaultAccount(): Promise<void> {
  if (ensured) return;
  if (!paperTradingStore.enabled) {
    ensured = true;
    return;
  }
  assertPaperWritesAllowed(DEFAULT_ACCOUNT_ID);
  await positionRepository.ensureAccount(
    DEFAULT_ACCOUNT_ID,
    DEFAULT_ACCOUNT_LABEL,
    DEFAULT_INITIAL_CASH_USD,
  );
  ensured = true;
}

export async function getDefaultAccount(): Promise<PaperAccountRow | null> {
  return getAccount(DEFAULT_ACCOUNT_ID);
}

export async function getAccount(accountId: string): Promise<PaperAccountRow | null> {
  if (!paperTradingStore.enabled) return null;
  return paperTradingStore.getAccount(accountId);
}

export async function resetDefaultAccount(initialCashUsd: number): Promise<PaperAccountRow> {
  return resetAccount(DEFAULT_ACCOUNT_ID, DEFAULT_ACCOUNT_LABEL, initialCashUsd);
}

// Reset the specified account: wipes trades/orders/fills/positions/cash-ledger and
// re-seeds cash with `initialCashUsd`. Used by the per-user `/paper/account/init`
// endpoint so a logged-in user's Reset button actually clears *their* history,
// not the shared default account.
export async function resetAccount(
  accountId: string,
  label: string,
  initialCashUsd: number,
): Promise<PaperAccountRow> {
  assertPaperWritesAllowed(accountId);
  const row: PaperAccountRow = {
    id: accountId,
    label,
    initialCashUsd,
    createdAt: new Date(),
  };
  await paperTradingStore.resetAccount(row);
  if (accountId === DEFAULT_ACCOUNT_ID) ensured = true;
  return row;
}

export { DEFAULT_ACCOUNT_ID } from '@oggregator/trading';
