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
  AtomicPaperExecutor,
  DEFAULT_ACCOUNT_ID,
  ExecutionMarketGateway,
  type FillModel,
  OptimisticFillModel,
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

export const paperTradingStore: PaperTradingStore = process.env['DATABASE_URL']
  ? PostgresPaperTradingStore.fromConnectionString(process.env['DATABASE_URL'])
  : new NoopPaperTradingStore();

export const usersStore: UsersStore = process.env['DATABASE_URL']
  ? PostgresUsersStore.fromConnectionString(process.env['DATABASE_URL'])
  : new NoopUsersStore();

export const venueCredentialsStore = process.env['DATABASE_URL']
  ? PostgresVenueCredentialsStore.fromConnectionString(process.env['DATABASE_URL'])
  : new NoopVenueCredentialsStore();
const dailyMode = process.env['OGG_EXCHANGE_TRADE_DAILY'];
export const exchangePortfolioLedgerStore = process.env['DATABASE_URL']
  ? PostgresExchangePortfolioLedgerStore.fromConnectionString(
      process.env['DATABASE_URL'],
      dailyMode === 'read' || dailyMode === 'write' ? dailyMode : 'off',
    )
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
const marginEngine: ApproximationMarginEngine | null =
  marginModeEnv === 'approximation' ? new ApproximationMarginEngine(quoteProvider) : null;

export const pnlService = new PnlService(
  positionRepository,
  quoteProvider,
  clock,
  fillEconomicsRepository,
);

export const paperAccountTransactions =
  paperTradingStore instanceof PostgresPaperTradingStore
    ? paperTradingStore.accountTransactions()
    : null;

export const atomicPaperExecutor = paperAccountTransactions
  ? new AtomicPaperExecutor({
      transactions: paperAccountTransactions,
      reads: paperTradingStore,
      fillEngine,
      market: new ExecutionMarketGateway(quoteProvider),
      margin: marginEngine,
      clock,
    })
  : null;

export function requireAtomicPaperExecutor(): AtomicPaperExecutor {
  if (!atomicPaperExecutor) throw new Error('Paper persistence is not configured');
  return atomicPaperExecutor;
}

export { fillEconomicsRepository, orderRepository, positionRepository, quoteProvider };

export async function getAccount(accountId: string): Promise<PaperAccountRow | null> {
  if (!paperTradingStore.enabled) return null;
  return paperTradingStore.getAccount(accountId);
}

export { DEFAULT_ACCOUNT_ID } from '@oggregator/trading';
