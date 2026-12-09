import {
  CreatePaperTradeNoteRequestSchema,
  CreatePaperTradeRequestSchema,
  ReducePaperTradeRequestSchema,
} from '@oggregator/protocol';
import type { FastifyInstance } from 'fastify';
import { buildPaperTradeFollow } from '../../paper-trade-follow.js';
import { paperTradeMarkStore } from '../../paper-trade-follow-services.js';
import { paperTradingStore } from '../../trading-services.js';
import { paperWritesAllowed, sendPaperWritesHalted } from '../../paper-write-gate.js';
import { paperActor, sendPaperCommandError } from './command-errors.js';
import { paperEvents } from './events.js';
import { activityToDto, fillToDto, orderToDto } from './mappers.js';
import { resolveScope } from './scope.js';
import {
  addTradeNote,
  closeTrade,
  createTrade,
  type TradeCommandResult,
  getPaperOverview,
  getTradeDetailOrThrow,
  listTradeSummaries,
  reduceTrade,
} from './workspace.js';

function persistenceUnavailable() {
  return { error: 'persistence_unavailable', message: 'DATABASE_URL not set' };
}

export async function paperTradesRoute(app: FastifyInstance) {
  app.get<{
    Querystring: { status?: 'open' | 'closed' | 'all'; limit?: string };
  }>('/paper/trades', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const status =
      req.query.status === 'open' || req.query.status === 'closed' || req.query.status === 'all'
        ? req.query.status
        : 'all';
    const limit = Math.min(Number(req.query.limit ?? '100') || 100, 500);
    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    return { trades: await listTradeSummaries(status, limit, accountId) };
  });

  app.get<{
    Params: { tradeId: string };
  }>('/paper/trades/:tradeId', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    try {
      return await getTradeDetailOrThrow(req.params.tradeId, accountId);
    } catch (err) {
      if (err instanceof Error && err.message === 'Trade not found') {
        return reply.status(404).send({ error: 'not_found', message: err.message });
      }
      throw err;
    }
  });

  app.get<{
    Params: { tradeId: string };
  }>('/paper/trades/:tradeId/followed', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    let detail;
    try {
      detail = await getTradeDetailOrThrow(req.params.tradeId, accountId);
    } catch (err) {
      if (err instanceof Error && err.message === 'Trade not found') {
        return reply.status(404).send({ error: 'not_found', message: err.message });
      }
      throw err;
    }
    const marks = await paperTradeMarkStore.loadForTrade(detail.id);
    const lastExpiry = detail.fills.map((fill) => fill.expiry).sort().at(-1);
    const stored = lastExpiry
      ? await paperTradingStore.getSettlementPrice(detail.underlying, lastExpiry)
      : null;
    return buildPaperTradeFollow(
      detail,
      marks,
      stored ? { priceUsd: stored.priceUsd, source: stored.source } : null,
    );
  });

  app.get('/paper/overview', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    return getPaperOverview(accountId);
  });

  app.post('/paper/trades', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const parsed = CreatePaperTradeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'invalid_body', issues: parsed.error.issues });
    }
    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    if (!paperWritesAllowed(accountId)) return sendPaperWritesHalted(reply);
    try {
      const result = await createTrade(parsed.data, accountId, paperActor(req));
      emitTradeCommand(accountId, result);
      return {
        trade: result.trade,
        order: orderToDto(result.order),
        fills: result.fills.map(fillToDto),
      };
    } catch (err) {
      const sent = sendPaperCommandError(req, reply, err);
      if (sent) return sent;
      throw err;
    }
  });

  app.post<{
    Params: { tradeId: string };
  }>('/paper/trades/:tradeId/notes', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const parsed = CreatePaperTradeNoteRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'invalid_body', issues: parsed.error.issues });
    }
    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    if (!paperWritesAllowed(accountId)) return sendPaperWritesHalted(reply);
    try {
      const result = await addTradeNote(req.params.tradeId, parsed.data, accountId, paperActor(req));
      paperEvents.emitTrade(result.trade);
      for (const activity of result.activities) {
        paperEvents.emitActivity(accountId, activityToDto(activity));
      }
      return result.trade;
    } catch (err) {
      const sent = sendPaperCommandError(req, reply, err);
      if (sent) return sent;
      throw err;
    }
  });

  app.post<{
    Params: { tradeId: string };
  }>('/paper/trades/:tradeId/actions/close', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    if (!paperWritesAllowed(accountId)) return sendPaperWritesHalted(reply);
    try {
      const result = await closeTrade(req.params.tradeId, accountId, paperActor(req));
      emitTradeCommand(accountId, result);
      return result.trade;
    } catch (err) {
      const sent = sendPaperCommandError(req, reply, err);
      if (sent) return sent;
      throw err;
    }
  });

  app.post<{
    Params: { tradeId: string };
  }>('/paper/trades/:tradeId/actions/reduce', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const parsed = ReducePaperTradeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'invalid_body', issues: parsed.error.issues });
    }
    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    if (!paperWritesAllowed(accountId)) return sendPaperWritesHalted(reply);
    try {
      const result = await reduceTrade(
        req.params.tradeId,
        parsed.data.fraction,
        accountId,
        paperActor(req),
      );
      emitTradeCommand(accountId, result);
      return result.trade;
    } catch (err) {
      const sent = sendPaperCommandError(req, reply, err);
      if (sent) return sent;
      throw err;
    }
  });
}

// Emits only what the committed transition returned, never a re-read guess.
function emitTradeCommand(accountId: string, result: TradeCommandResult): void {
  paperEvents.emitOrder(orderToDto(result.order), result.fills.map(fillToDto));
  paperEvents.emitTrade(result.trade);
  for (const activity of result.activities) {
    paperEvents.emitActivity(accountId, activityToDto(activity));
  }
}
