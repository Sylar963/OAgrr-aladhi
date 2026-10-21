import { getClerkToken } from '@lib/clerk-token';
import { fetchJson } from '@lib/http';
import { type PaperTradeFollowDto, PaperTradeFollowSchema } from '@oggregator/protocol';
import type {
  CreatePaperTradeNoteRequest,
  CreatePaperTradeRequest,
  InitPaperAccountRequest,
  PaperAccountDto,
  PaperFillDto,
  PaperOrderDto,
  PaperOverviewDto,
  PaperPnlDto,
  PaperPositionDto,
  PaperTradeDetailDto,
  PaperTradeSummaryDto,
  PlaceOrderRequest,
} from '@oggregator/protocol';

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '/api';

let paperAccountScope: string | null = null;
export function setPaperAccountScope(accountId: string | null): void {
  paperAccountScope = accountId;
}
export function getPaperAccountScope(): string | null {
  return paperAccountScope;
}
function paperScopeHeaders(): Record<string, string> {
  return paperAccountScope ? { 'X-Paper-Account': paperAccountScope } : {};
}

export interface PlaceOrderResponse {
  order: PaperOrderDto;
  fills: PaperFillDto[];
}

export interface CreateTradeResponse extends PlaceOrderResponse {
  trade: PaperTradeDetailDto;
}

async function getHeaders(): Promise<HeadersInit> {
  const headers: HeadersInit = { 'Content-Type': 'application/json' };
  const token = await getClerkToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (paperAccountScope) {
    headers['X-Paper-Account'] = paperAccountScope;
  }
  return headers;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: await getHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const payload = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(payload.message ?? payload.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export async function placeOrder(req: PlaceOrderRequest): Promise<PlaceOrderResponse> {
  return postJson<PlaceOrderResponse>('/paper/orders', req);
}

export function createTrade(req: CreatePaperTradeRequest): Promise<CreateTradeResponse> {
  return postJson<CreateTradeResponse>('/paper/trades', req);
}

export function addTradeNote(
  tradeId: string,
  req: CreatePaperTradeNoteRequest,
): Promise<PaperTradeDetailDto> {
  return postJson<PaperTradeDetailDto>(`/paper/trades/${tradeId}/notes`, req);
}

export function closeTrade(tradeId: string): Promise<PaperTradeDetailDto> {
  return postJson<PaperTradeDetailDto>(`/paper/trades/${tradeId}/actions/close`, {});
}

export function reduceTrade(tradeId: string, fraction: number): Promise<PaperTradeDetailDto> {
  return postJson<PaperTradeDetailDto>(`/paper/trades/${tradeId}/actions/reduce`, { fraction });
}

export function getPaperAccount(): Promise<PaperAccountDto> {
  return fetchJson('/paper/account', paperScopeHeaders());
}

export function initPaperAccount(req: InitPaperAccountRequest): Promise<PaperAccountDto> {
  return postJson<PaperAccountDto>('/paper/account/init', req);
}

export function getPositions(): Promise<{ positions: PaperPositionDto[] }> {
  return fetchJson('/paper/positions', paperScopeHeaders());
}

export function getPnl(): Promise<PaperPnlDto> {
  return fetchJson('/paper/pnl', paperScopeHeaders());
}

export function getOrders(limit = 50): Promise<{ orders: PaperOrderDto[] }> {
  return fetchJson(`/paper/orders?limit=${limit}`, paperScopeHeaders());
}

export function getOverview(): Promise<PaperOverviewDto> {
  return fetchJson('/paper/overview', paperScopeHeaders());
}

export function getTrades(
  status: 'open' | 'closed' | 'all' = 'all',
  limit = 100,
): Promise<{ trades: PaperTradeSummaryDto[] }> {
  return fetchJson(`/paper/trades?status=${status}&limit=${limit}`, paperScopeHeaders());
}

export function getTrade(tradeId: string): Promise<PaperTradeDetailDto> {
  return fetchJson(`/paper/trades/${tradeId}`, paperScopeHeaders());
}

export async function getTradeFollow(tradeId: string): Promise<PaperTradeFollowDto> {
  const raw = await fetchJson<unknown>(
    `/paper/trades/${encodeURIComponent(tradeId)}/followed`,
    paperScopeHeaders(),
  );
  return PaperTradeFollowSchema.parse(raw);
}

export function getActivity(
  limit = 100,
  tradeId?: string,
): Promise<{ activity: PaperTradeDetailDto['activity'] }> {
  const suffix = tradeId ? `&tradeId=${encodeURIComponent(tradeId)}` : '';
  return fetchJson(`/paper/activity?limit=${limit}${suffix}`, paperScopeHeaders());
}

export function getFills(limit = 100, tradeId?: string): Promise<{ fills: PaperFillDto[] }> {
  const suffix = tradeId ? `&tradeId=${encodeURIComponent(tradeId)}` : '';
  return fetchJson(`/paper/fills?limit=${limit}${suffix}`, paperScopeHeaders());
}

export interface SyncAuthResponse {
  accountId: string;
}

/** Called once after Clerk sign-in: upserts the user + paper account server-side. */
export async function syncAuth(): Promise<SyncAuthResponse> {
  const res = await fetch(`${API_BASE}/paper/auth/sync`, {
    method: 'POST',
    headers: await getHeaders(),
  });
  if (!res.ok) {
    const payload = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new Error(payload.message ?? payload.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<SyncAuthResponse>;
}
