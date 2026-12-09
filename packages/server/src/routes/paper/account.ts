import { InitPaperAccountRequestSchema, type PaperAccountDto } from '@oggregator/protocol';
import { DEFAULT_ACCOUNT_LABEL, DEFAULT_INITIAL_CASH_USD, ResetDisabledError } from '@oggregator/trading';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { getAccount, paperTradingStore, requireAtomicPaperExecutor } from '../../trading-services.js';
import { paperActor, sendPaperCommandError } from './command-errors.js';
import { paperWritesAllowed, sendPaperWritesHalted } from '../../paper-write-gate.js';
import { resolveScope } from './scope.js';

function persistenceUnavailable() {
  return { error: 'persistence_unavailable', message: 'DATABASE_URL not set' };
}

// Label fallback used only when no persisted account row exists yet (toDto).
// On a scoped funded-run account the label comes from the persisted row.
function fallbackLabel(req: FastifyRequest): string {
  return req.user ? `${req.user.label}'s Account` : DEFAULT_ACCOUNT_LABEL;
}

export async function paperAccountRoute(app: FastifyInstance) {
  app.get('/paper/account', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const id = await resolveScope(req, reply);
    if (id === null) return reply;
    const account = await getAccount(id);
    return toDto(account, id, fallbackLabel(req));
  });

  app.post('/paper/account/init', async (req, reply) => {
    if (!paperTradingStore.enabled) {
      return reply.status(503).send(persistenceUnavailable());
    }
    const parsed = InitPaperAccountRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'invalid_body', issues: parsed.error.issues });
    }
    const id = await resolveScope(req, reply);
    if (id === null) return reply;
    if (!paperWritesAllowed(id)) return sendPaperWritesHalted(reply);
    const label = fallbackLabel(req);
    try {
      // Atomic modes never delete fill or cash history, so an existing account
      // cannot be reset until an append-only account-generation design exists.
      const result = await requireAtomicPaperExecutor().initializeAccount({
        id,
        label,
        initialCashUsd: parsed.data.initialCashUsd,
        createdAt: new Date(),
        actor: paperActor(req),
      });
      if (result.status === 'already_initialized') throw new ResetDisabledError();
      return toDto(result.account, id, label);
    } catch (err) {
      const sent = sendPaperCommandError(req, reply, err);
      if (sent) return sent;
      throw err;
    }
  });
}

function toDto(
  account: Awaited<ReturnType<typeof getAccount>>,
  fallbackId: string,
  fallbackLabel: string,
): PaperAccountDto {
  if (!account) {
    return {
      id: fallbackId,
      label: fallbackLabel,
      initialCashUsd: DEFAULT_INITIAL_CASH_USD,
      createdAt: null,
      isInitialized: false,
    };
  }
  return {
    id: account.id,
    label: account.label,
    initialCashUsd: account.initialCashUsd,
    createdAt: account.createdAt.toISOString(),
    isInitialized: true,
  };
}
