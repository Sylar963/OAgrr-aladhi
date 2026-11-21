import {
  ParadexKeySlotsSchema,
  PortfolioCloseNowSchema,
  ParadexAccountResponseSchema,
  ParadexRfqsResponseSchema,
  ThalexAccountResponseSchema,
} from '@oggregator/protocol';
import { getClerkToken } from '@lib/clerk-token';
import {
  type DeriveSessionKeyConfirm,
  type DeriveSessionKeyGrant,
  type EquityHistoryRange,
  type EquityHistoryResponse,
  type EquityHistoryVenue,
  type ExchangePortfolioVenue,
  type ParadexConnect,
  type ParadexTokenSettings,
  type ExchangeTradesResponse,
  type LiveStatus,
  type PortfolioMetrics,
  type PortfolioSource,
  PortfolioSourceSchema as SharedPortfolioSourceSchema,
  type PositionLeg,
  type PositionLegInput,
  type ThalexKeySlots,
  VENUE_IDS,
  type VenueEnvironment,
  type VenueId,
  type VenueMarginResponse,
  type VolShockResult,
  type VolShockScenario,
} from '@oggregator/protocol';
import { z } from 'zod';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '/api';

async function getHeaders(providedToken?: string): Promise<HeadersInit> {
  const headers: HeadersInit = { 'Content-Type': 'application/json' };
  const token = providedToken ?? (await getClerkToken());
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

interface ResponseSchema<T> {
  safeParse(
    input: unknown,
  ): { success: true; data: T } | { success: false; error: { message: string } };
}

async function parseResponse<T>(
  res: Response,
  schema: ResponseSchema<T>,
  path: string,
): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const payload = (body ?? {}) as { message?: string; error?: string };
    throw new Error(payload.message ?? payload.error ?? `HTTP ${res.status}`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new Error(`invalid response from ${path}: ${parsed.error.message}`);
  }
  return parsed.data;
}

async function getJson<T>(path: string, schema: ResponseSchema<T>, token?: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { headers: await getHeaders(token) });
  return parseResponse(res, schema, path);
}

async function postJson<T>(
  path: string,
  body: unknown,
  schema: ResponseSchema<T>,
  token?: string,
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: await getHeaders(token),
    body: JSON.stringify(body),
  });
  return parseResponse(res, schema, path);
}

async function deleteRequest<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'DELETE',
    headers: await getHeaders(),
  });
  return parseResponse(res, schema, path);
}

const WebVenueIdSchema = z.enum(VENUE_IDS);

const PositionLegSchema: z.ZodType<PositionLeg> = z.object({
  legId: z.string().min(1),
  underlying: z.string().min(1),
  expiry: z.string(),
  strike: z.number(),
  optionRight: z.enum(['call', 'put']),
  size: z.number(),
  entryPriceUsd: z.number(),
  entryIv: z.number().nullable(),
  entryIvIsModel: z.boolean().optional(),
  entryIvSource: z.enum(['fill', 'first_seen']).optional(),
  entryUnderlyingUsd: z.number().positive().nullable().optional(),
  realizedPnlUsd: z.number().default(0),
  entryTs: z.number(),
  venueHint: WebVenueIdSchema.nullable(),
  source: z.custom<PortfolioSource>(
    (value) => SharedPortfolioSourceSchema.safeParse(value).success,
  ),
}) as z.ZodType<PositionLeg>;

export type { PortfolioSource } from '@oggregator/protocol';
const WebPortfolioSourceSchema = z.custom<PortfolioSource>(
  (value) => SharedPortfolioSourceSchema.safeParse(value).success,
);

export interface ThalexConnectRequest {
  kid: string;
  privateKeyPem: string;
  account?: string;
  env?: 'prod' | 'test';
}

export type VenueConnectRequest = ThalexConnectRequest | ParadexConnect;

export interface VenueConnectionState {
  venue: VenueId;
  configured: boolean;
  connected: boolean;
}

const VenueConnectionStateSchema: z.ZodType<VenueConnectionState> = z.object({
  venue: WebVenueIdSchema,
  configured: z.boolean(),
  connected: z.boolean(),
}) as z.ZodType<VenueConnectionState>;

export async function connectVenue(
  venue: string,
  body: VenueConnectRequest,
  token?: string,
): Promise<VenueConnectionState> {
  return postJson(`/portfolio/venue-credentials/${venue}`, body, VenueConnectionStateSchema, token);
}

const DeriveSessionKeyGrantResponseSchema: z.ZodType<DeriveSessionKeyGrant> = z.object({
  publicSessionKey: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  expirySec: z.number().int().positive(),
  ipWhitelist: z.array(z.string()),
  label: z.string(),
});

export async function issueDeriveSessionKey(): Promise<DeriveSessionKeyGrant> {
  return postJson(
    '/portfolio/venue-credentials/derive/session-key',
    {},
    DeriveSessionKeyGrantResponseSchema,
  );
}

export async function confirmDeriveSessionKey(
  body: DeriveSessionKeyConfirm,
): Promise<VenueConnectionState> {
  return postJson(
    '/portfolio/venue-credentials/derive/session-key/confirm',
    body,
    VenueConnectionStateSchema,
  );
}

const ParadexTokenSettingsResponseSchema: z.ZodType<ParadexTokenSettings> = z.object({
  expiryDurationSec: z.number().int().positive(),
  allowedCidrs: z.array(z.string()),
  name: z.string(),
});

export async function fetchParadexTokenSettings(): Promise<ParadexTokenSettings> {
  return getJson(
    '/portfolio/venue-credentials/paradex/token-settings',
    ParadexTokenSettingsResponseSchema,
  );
}

/** Without an environment every stored key of the venue is removed. */
export async function disconnectVenue(
  venue: string,
  environment?: VenueEnvironment,
): Promise<VenueConnectionState> {
  const query = environment == null ? '' : `?environment=${environment}`;
  return deleteRequest(`/portfolio/venue-credentials/${venue}${query}`, VenueConnectionStateSchema);
}

const VenueEnvironmentSchema = z.enum(['prod', 'test']);

const ThalexKeySlotsSchema: z.ZodType<ThalexKeySlots> = z.object({
  venue: z.literal('thalex'),
  slots: z.array(
    z.object({
      environment: VenueEnvironmentSchema,
      configured: z.boolean(),
      active: z.boolean(),
      connected: z.boolean(),
      kidHint: z.string().nullable(),
      account: z.string().nullable(),
    }),
  ),
});

export async function fetchThalexKeySlots(): Promise<ThalexKeySlots> {
  return getJson('/portfolio/venue-credentials/thalex/keys', ThalexKeySlotsSchema);
}

export async function activateThalexEnvironment(
  environment: VenueEnvironment,
): Promise<ThalexKeySlots> {
  return postJson(
    '/portfolio/venue-credentials/thalex/activate',
    { environment },
    ThalexKeySlotsSchema,
  );
}

export function fetchParadexKeySlots() {
  return getJson('/portfolio/venue-credentials/paradex/keys', ParadexKeySlotsSchema);
}

export function activateParadexEnvironment(environment: VenueEnvironment) {
  return postJson(
    '/portfolio/venue-credentials/paradex/activate',
    { environment },
    ParadexKeySlotsSchema,
  );
}

const LiveStatusResponseSchema: z.ZodType<LiveStatus> = z.object({
  state: z.enum(['disarmed', 'armed', 'killed']),
  killedReason: z.string().nullable(),
  keyBound: z.boolean(),
  tradingKeys: z
    .array(
      z.object({
        environment: VenueEnvironmentSchema,
        kidHint: z.string(),
        venueAccount: z.string(),
      }),
    )
    .default([]),
  stepUpEnrolled: z.boolean().default(false),
  venue: z.object({ name: z.string(), connected: z.boolean() }),
  alerts: z.object({
    telegramConfigured: z.boolean(),
    emailConfigured: z.boolean(),
    testDelivered: z.boolean(),
  }),
  journal: z.object({ lastSeq: z.number(), chainOk: z.boolean() }),
}) as z.ZodType<LiveStatus>;

export type LiveTradingAvailability =
  | { kind: 'off' }
  | { kind: 'not_entitled' }
  | { kind: 'daemon_unavailable' }
  | { kind: 'ready'; status: LiveStatus };

/** Trading keys are only visible through the execution daemon, behind the live-trading gate. */
export async function fetchLiveTradingAvailability(): Promise<LiveTradingAvailability> {
  const res = await fetch(`${API_BASE}/live/status`, { headers: await getHeaders() });
  if (res.status === 404) return { kind: 'off' };
  if (res.status === 401 || res.status === 403) return { kind: 'not_entitled' };
  if (res.status === 503) return { kind: 'daemon_unavailable' };
  return {
    kind: 'ready',
    status: await parseResponse(res, LiveStatusResponseSchema, '/live/status'),
  };
}

export async function venueStatus(venue: string): Promise<VenueConnectionState> {
  return getJson(`/portfolio/venue-credentials/${venue}/status`, VenueConnectionStateSchema);
}

export async function listVenueConnections(token?: string): Promise<VenueConnectionState[]> {
  const result = await getJson(
    '/portfolio/venue-credentials',
    z.object({ venues: z.array(VenueConnectionStateSchema) }),
    token,
  );
  return result.venues;
}

export async function restoreVenueConnections(token?: string): Promise<VenueConnectionState[]> {
  const result = await postJson(
    '/portfolio/venue-credentials/reconnect',
    {},
    z.object({ venues: z.array(VenueConnectionStateSchema) }),
    token,
  );
  return result.venues;
}

const LinearPositionSchema = z.object({
  instrumentName: z.string(),
  underlying: z.string(),
  kind: z.enum(['perpetual', 'future']),
  expiry: z.string().nullable(),
  sizeCoin: z.number(),
  entryPriceUsd: z.number(),
  markPriceUsd: z.number().nullable(),
  source: WebPortfolioSourceSchema,
});

const PortfolioTotalsSchema = z.object({
  netDeltaCoin: z.number(),
  optionsDeltaCoin: z.number().default(0),
  linearDeltaCoin: z.number().default(0),
  netGammaUsd: z.number(),
  netVegaUsd: z.number(),
  netThetaUsd: z.number(),
  netVannaUsd: z.number(),
  netVolgaUsd: z.number(),
  unrealizedPnlUsd: z.number(),
});

const VegaByStrikeRowSchema = z.object({
  strike: z.number(),
  expiry: z.string(),
  optionRight: z.enum(['call', 'put']),
  delta: z.number(),
  vega: z.number(),
  gamma: z.number(),
  theta: z.number(),
  vanna: z.number(),
  volga: z.number(),
  contracts: z.number(),
});

const StrategyGroupSchema = z.object({
  groupId: z.string(),
  kind: z.enum([
    'naked',
    'call_spread',
    'put_spread',
    'straddle',
    'strangle',
    'iron_condor',
    'iron_butterfly',
  ]),
  underlying: z.string(),
  expiry: z.string(),
  legIds: z.array(z.string()),
  legs: z.array(
    z.object({
      legId: z.string(),
      strike: z.number(),
      optionRight: z.enum(['call', 'put']),
      size: z.number(),
      entryPriceUsd: z.number(),
    }),
  ),
  netEntryPremiumUsd: z.number(),
  debitOrCredit: z.enum(['debit', 'credit', 'flat']),
  maxProfitUsd: z.number().nullable(),
  maxLossUsd: z.number().nullable(),
  breakEvenSpotsUsd: z.array(z.number()),
  grossDebitUsd: z.number().nonnegative(),
  grossCreditUsd: z.number().nonnegative(),
  totals: PortfolioTotalsSchema,
});

const ExpiryBucketRowSchema = z.object({
  expiry: z.string(),
  dte: z.number(),
  vega: z.number(),
  gamma: z.number(),
  theta: z.number(),
  contracts: z.number(),
});

const BreakEvenIvRowSchema = z.object({
  legId: z.string(),
  strike: z.number(),
  expiry: z.string(),
  optionRight: z.enum(['call', 'put']),
  entryIv: z.number().nullable(),
  currentMarkUsd: z.number().nullable(),
  currentIv: z.number().nullable(),
  breakEvenIv: z.number().nullable(),
  ivCushionPct: z.number().nullable(),
  currentIvIsModel: z.boolean().optional(),
  beNote: z.enum(['capped', 'below_intrinsic', 'above_upper']).optional(),
});

const ShockGridCellSchema = z.object({
  atmShiftVolPts: z.number(),
  skewShiftPerLogK: z.number(),
  totalPnlUsd: z.number(),
});

const ShockGridMetaSchema = z.object({
  totalLegs: z.number().int().nonnegative(),
  pricedLegs: z.number().int().nonnegative(),
  excludedLegIds: z.array(z.string()),
  anchor: z.literal('per_leg_forward'),
});

const PnlAttributionSchema = z.object({
  openPnlUsd: z.number(),
  spotUsd: z.number(),
  timeUsd: z.number(),
  volUsd: z.number(),
  otherUsd: z.number(),
  unattributedUsd: z.number(),
  attributedLegs: z.number().int().nonnegative(),
  totalLegs: z.number().int().nonnegative(),
});

const EntryVolDriftSchema = z.object({
  atmShiftVolPts: z.number(),
  skewShiftPerLogK: z.number(),
  volPnlUsd: z.number(),
  anchoredLegs: z.number().int().nonnegative(),
  basis: z.enum(['entry', 'first_seen', 'mixed']),
});

const PortfolioPnlCurveStatusSchema = z.enum(['ok', 'empty', 'mixed_underlyings', 'missing_marks']);

const PortfolioPnlPointSchema = z.object({
  underlyingPriceUsd: z.number(),
  nowPnlUsd: z.number(),
  forwardPnlUsd: z.number().nullable(),
  expiryPnlUsd: z.number(),
});

const ExpiryRiskWindowSchema = z.object({
  from: z.string(),
  until: z.string(),
  liveLegIds: z.array(z.string()),
  netCallSize: z.number(),
  upsideUnbounded: z.boolean(),
  lossAtZeroSpotUsd: z.number(),
  worstLossUsd: z.number().nullable(),
  worstLossSpotUsd: z.number().nullable(),
  bestProfitUsd: z.number().nullable().default(null),
  bestProfitSpotUsd: z.number().nullable().default(null),
  breakevenSpotsUsd: z.array(z.number()).default([]),
});

const PortfolioPnlCurveSchema = z.object({
  status: PortfolioPnlCurveStatusSchema,
  underlying: z.string().nullable(),
  currentSpotUsd: z.number().nullable(),
  breakEvenPricesUsd: z.array(z.number()),
  maxProfitUsd: z.number().nullable(),
  maxLossUsd: z.number().nullable(),
  upsideBounded: z.boolean(),
  downsideBounded: z.boolean(),
  points: z.array(PortfolioPnlPointSchema),
  expiryBasis: z.enum(['common_expiry', 'mixed_expiry']).default('common_expiry'),
  riskWindows: z.array(ExpiryRiskWindowSchema).default([]),
});

const PortfolioMetricsSchema: z.ZodType<PortfolioMetrics> = z.object({
  closeNow: z
    .custom<NonNullable<PortfolioMetrics['closeNow']>>(
      (value) => PortfolioCloseNowSchema.safeParse(value).success,
    )
    .nullable()
    .optional(),
  accountId: z.string(),
  generatedAt: z.number(),
  forwardDays: z.number(),
  totals: PortfolioTotalsSchema,
  pnlCurve: PortfolioPnlCurveSchema,
  byStrike: z.array(VegaByStrikeRowSchema),
  byExpiry: z.array(ExpiryBucketRowSchema),
  breakEven: z.array(BreakEvenIvRowSchema),
  shockGrid: z.array(z.array(ShockGridCellSchema)),
  shockGridMeta: ShockGridMetaSchema,
  entryShockGrid: z.array(z.array(ShockGridCellSchema)).optional(),
  entryDrift: EntryVolDriftSchema.nullable().optional(),
  pnlAttribution: PnlAttributionSchema.nullable().optional(),
  strategies: z.array(StrategyGroupSchema),
  accounting: z.object({
    openGrossDebitUsd: z.number().nonnegative(),
    openGrossCreditUsd: z.number().nonnegative(),
    openNetPremiumUsd: z.number(),
    lifetimeGrossDebitUsd: z.number().nonnegative().nullable(),
    lifetimeGrossCreditUsd: z.number().nonnegative().nullable(),
    knownFeesUsd: z.number().nullable(),
    realizedPnlUsd: z.number(),
    persistedTradeCount: z.number().int().nonnegative().nullable(),
    historyFromMs: z.number().int().nonnegative().nullable(),
    lastSyncedAtMs: z.number().int().nonnegative().nullable(),
    persistence: z.enum(['venue_history', 'position_snapshot', 'unavailable']),
  }),
  linearPositions: z.array(LinearPositionSchema).default([]),
  deltaByUnderlying: z
    .array(
      z.object({
        underlying: z.string(),
        optionsDeltaCoin: z.number().nullable(),
        linearDeltaCoin: z.number(),
        netDeltaCoin: z.number().nullable(),
        hedgeState: z.enum(['neutral', 'offsetting', 'long', 'short', 'unknown']),
      }),
    )
    .optional(),
}) as z.ZodType<PortfolioMetrics>;

const VolShockLegResultSchema = z.object({
  legId: z.string(),
  pnlUsd: z.number(),
  bumpedIv: z.number(),
  bumpedMarkUsd: z.number(),
});

const VolShockScenarioSchema: z.ZodType<VolShockScenario> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('parallel'), bumpVolPts: z.number() }),
  z.object({ kind: z.literal('skew_tilt'), atmStrike: z.number(), slopePerLogK: z.number() }),
  z.object({ kind: z.literal('term_twist'), pivotDays: z.number(), slopePerYear: z.number() }),
  z.object({
    kind: z.literal('atm_bump'),
    atmStrike: z.number(),
    widthPct: z.number(),
    bumpVolPts: z.number(),
  }),
]) as z.ZodType<VolShockScenario>;

const VolShockResultSchema: z.ZodType<VolShockResult> = z.object({
  scenario: VolShockScenarioSchema,
  totalPnlUsd: z.number(),
  byLeg: z.array(VolShockLegResultSchema),
}) as z.ZodType<VolShockResult>;

const PositionsResponseSchema = z.object({
  accountId: z.string(),
  source: WebPortfolioSourceSchema.optional(),
  positions: z.array(PositionLegSchema),
});
export type PositionsResponse = z.infer<typeof PositionsResponseSchema>;

const MetricsResponseSchema = z.object({
  accountId: z.string(),
  source: WebPortfolioSourceSchema.optional(),
  metrics: PortfolioMetricsSchema.nullable(),
  positions: z.array(PositionLegSchema),
});
export type MetricsResponse = z.infer<typeof MetricsResponseSchema>;

const ScenariosResponseSchema = z.object({
  results: z.array(VolShockResultSchema),
});
export type ScenariosResponse = z.infer<typeof ScenariosResponseSchema>;

// Server returns `{ leg: null, closed: true }` when an upsert closes the
// position flat; otherwise it returns the merged/created leg.
const AddPositionResponseSchema = z.union([
  z.object({ leg: PositionLegSchema, closed: z.literal(true).optional() }),
  z.object({ leg: z.null(), closed: z.literal(true) }),
]);
export type AddPositionResponse = z.infer<typeof AddPositionResponseSchema>;
const RemovePositionResponseSchema = z.object({
  legId: z.string(),
  removed: z.boolean(),
});

export function fetchPositions(
  source: PortfolioSource = 'manual',
  underlying?: string,
): Promise<PositionsResponse> {
  const params = new URLSearchParams();
  params.set('source', source);
  if (underlying) params.set('underlying', underlying);
  return getJson(`/portfolio/positions?${params.toString()}`, PositionsResponseSchema);
}

const ExchangePortfolioVenueValues = [
  'derive',
  'thalex',
  'paradex',
] as const satisfies readonly ExchangePortfolioVenue[];

const ExchangeTradesResponseSchema: z.ZodType<ExchangeTradesResponse> = z.object({
  accountId: z.string(),
  venue: z.enum(ExchangePortfolioVenueValues),
  ledgerEnabled: z.boolean(),
  trades: z.array(
    z.object({
      venue: z.enum(ExchangePortfolioVenueValues),
      tradeId: z.string().min(1),
      orderId: z.string().nullable(),
      groupId: z.string().nullable(),
      instrumentName: z.string().min(1),
      underlying: z.string().min(1),
      expiry: z.string(),
      strike: z.number(),
      optionRight: z.enum(['call', 'put']),
      direction: z.enum(['buy', 'sell']),
      amount: z.number(),
      priceUsd: z.number(),
      feeUsd: z.number().nullable(),
      realizedPnlUsd: z.number().nullable(),
      liquidityRole: z.enum(['maker', 'taker']).nullable(),
      timestampMs: z.number(),
    }),
  ),
});

export interface ExchangeTradesQuery {
  venue: ExchangePortfolioVenue;
  underlying: string;
  expiry: string;
  strike: number;
  right: 'call' | 'put';
}

export function fetchExchangeTrades(query: ExchangeTradesQuery): Promise<ExchangeTradesResponse> {
  const params = new URLSearchParams({
    venue: query.venue,
    underlying: query.underlying,
    expiry: query.expiry,
    strike: String(query.strike),
    right: query.right,
  });
  return getJson(`/portfolio/exchange-trades?${params.toString()}`, ExchangeTradesResponseSchema);
}

const EquityHistoryVenueValues = [
  'derive',
  'thalex',
  'paradex',
] as const satisfies readonly EquityHistoryVenue[];
const EquityHistoryRangeValues = ['1M', '3M'] as const satisfies readonly EquityHistoryRange[];

const EquityHistoryResponseSchema: z.ZodType<EquityHistoryResponse> = z.object({
  accountId: z.string(),
  venue: z.enum(EquityHistoryVenueValues),
  range: z.enum(EquityHistoryRangeValues),
  basis: z.enum(['venue_value', 'cash_replay']),
  fetchedAt: z.number(),
  points: z.array(z.object({ ts: z.number(), equityUsd: z.number() })),
});

export function isEquityHistoryVenue(source: PortfolioSource): source is EquityHistoryVenue {
  return (EquityHistoryVenueValues as readonly string[]).includes(source);
}

export function fetchEquityHistory(
  venue: EquityHistoryVenue,
  range: EquityHistoryRange,
): Promise<EquityHistoryResponse> {
  const params = new URLSearchParams({ venue, range });
  return getJson(`/portfolio/equity-history?${params.toString()}`, EquityHistoryResponseSchema);
}

const VenueMarginResponseSchema: z.ZodType<VenueMarginResponse> = z.object({
  accountId: z.string(),
  venue: z.enum(['thalex', 'paradex']),
  initialMarginUsd: z.number(),
  marginUsd: z.number(),
  remainingMarginUsd: z.number(),
  maintenanceMarginUsd: z.number().nullable().optional(),
  updatedAt: z.number(),
});

export function fetchVenueMargin(
  venue: VenueMarginResponse['venue'],
): Promise<VenueMarginResponse> {
  const params = new URLSearchParams({ venue });
  return getJson(`/portfolio/venue-margin?${params.toString()}`, VenueMarginResponseSchema);
}

export function fetchMetrics(
  forwardDays: number,
  source: PortfolioSource = 'manual',
  underlying?: string,
): Promise<MetricsResponse> {
  const params = new URLSearchParams();
  if (forwardDays > 0) params.set('forwardDays', String(forwardDays));
  params.set('source', source);
  if (underlying) params.set('underlying', underlying);
  return getJson(`/portfolio/metrics?${params.toString()}`, MetricsResponseSchema);
}

export function addPosition(input: PositionLegInput): Promise<AddPositionResponse> {
  return postJson('/portfolio/positions', input, AddPositionResponseSchema);
}

export function removePosition(legId: string): Promise<{ legId: string; removed: boolean }> {
  const encoded = encodeURIComponent(legId);
  return deleteRequest(`/portfolio/positions/${encoded}`, RemovePositionResponseSchema);
}

export function runScenarios(
  scenarios: VolShockScenario[],
  source: PortfolioSource = 'manual',
): Promise<ScenariosResponse> {
  return postJson(`/portfolio/scenarios?source=${source}`, { scenarios }, ScenariosResponseSchema);
}

export function fetchParadexAccount() {
  return getJson('/portfolio/paradex/account', ParadexAccountResponseSchema);
}

export function fetchThalexAccount() {
  return getJson('/portfolio/thalex/account', ThalexAccountResponseSchema);
}

export function fetchParadexRfqs(underlying: string, cursor?: string) {
  const params = new URLSearchParams({ underlying });
  if (cursor != null) params.set('cursor', cursor);
  return getJson(`/portfolio/paradex/rfqs?${params}`, ParadexRfqsResponseSchema);
}
