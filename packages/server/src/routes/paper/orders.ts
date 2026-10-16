import { PlaceOrderRequestSchema } from '@oggregator/protocol';
import type { FastifyInstance } from 'fastify';
import { paperWritesAllowed, sendPaperWritesHalted } from '../../paper-write-gate.js';
import {
  orderRepository,
  paperTradingStore,
  requireAtomicPaperExecutor,
} from '../../trading-services.js';
import { paperActor, sendPaperCommandError } from './command-errors.js';
import { paperEvents } from './events.js';
import { fillToDto, orderToDto } from './mappers.js';
import { resolveScope } from './scope.js';

export async function paperOrdersRoute(app: FastifyInstance) {
  app.post<{
    Body: unknown;
  }>('/paper/orders', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply
        .status(503)
        .send({ error: 'persistence_unavailable', message: 'DATABASE_URL not set' });
    }

    const parsed = PlaceOrderRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'invalid_body', issues: parsed.error.issues });
    }

    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    if (!paperWritesAllowed(accountId)) return sendPaperWritesHalted(reply);

    let result: Awaited<ReturnType<ReturnType<typeof requireAtomicPaperExecutor>['placeOrder']>>;
    try {
      result = await requireAtomicPaperExecutor().placeOrder({
        accountId,
        actor: paperActor(req),
        legs: parsed.data.legs.map((leg) => ({
          side: leg.side,
          optionRight: leg.optionRight,
          underlying: leg.underlying,
          expiry: leg.expiry,
          strike: leg.strike,
          quantity: leg.quantity,
          quantityUnit: 'base',
          preferredVenues: leg.preferredVenues ?? null,
        })),
        venueFilter: parsed.data.venueFilter,
        ...(parsed.data.clientOrderId ? { clientOrderId: parsed.data.clientOrderId } : {}),
      });
    } catch (err) {
      const sent = sendPaperCommandError(req, reply, err);
      if (sent) return sent;
      throw err;
    }

    const orderDto = orderToDto(result.order);
    const fillsDto = result.fills.map(fillToDto);
    paperEvents.emitOrder(orderDto, fillsDto);
    return { order: orderDto, fills: fillsDto };
  });

  app.get<{
    Querystring: { limit?: string };
  }>('/paper/orders', async (req, reply) => {
    const accountId = await resolveScope(req, reply);
    if (accountId === null) return reply;
    const limit = Math.min(Number(req.query.limit ?? '50') || 50, 500);
    const orders = await orderRepository.listOrders(accountId, limit);
    return { orders: orders.map(orderToDto) };
  });
}
