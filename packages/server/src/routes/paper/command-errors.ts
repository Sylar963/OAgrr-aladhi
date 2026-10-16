import {
  PaperAccountOwnershipError,
  PaperCommitIndeterminateError,
  type PaperActor,
  PaperPersistenceError,
} from '@oggregator/db';
import {
  InsufficientMarginError,
  InvalidOrderError,
  MarginCheckUnavailableError,
  NoLiquidityError,
  PaperAccountMissingError,
  PaperConflictError,
  ResetDisabledError,
  TradeFlatError,
  TradeNotFoundError,
  TradingError,
} from '@oggregator/trading';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { PaperWritesHaltedError, sendPaperWritesHalted } from '../../paper-write-gate.js';
import { CommittedReadError } from './workspace.js';

export function paperActor(req: FastifyRequest): PaperActor {
  return req.user ? { kind: 'user', id: req.user.id } : { kind: 'system', id: 'anonymous' };
}

// Messages never echo SQL, other account ids, or payloads.
export function sendPaperCommandError(
  req: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
): FastifyReply | null {
  if (err instanceof PaperWritesHaltedError) return sendPaperWritesHalted(reply);
  if (err instanceof PaperConflictError) {
    return reply
      .status(409)
      .send({ error: 'paper_conflict', message: err.message, retryable: true });
  }
  if (err instanceof PaperAccountMissingError) {
    return reply.status(409).send({ error: 'account_not_initialized', message: err.message });
  }
  if (err instanceof ResetDisabledError) {
    return reply.status(409).send({ error: 'reset_disabled', message: err.message });
  }
  if (
    err instanceof TradeNotFoundError ||
    err instanceof TradeFlatError ||
    err instanceof PaperAccountOwnershipError
  ) {
    const message = err instanceof TradeFlatError ? err.message : 'Trade not found';
    return reply.status(404).send({ error: 'not_found', message });
  }
  if (err instanceof NoLiquidityError) {
    return reply
      .status(422)
      .send({ error: 'no_liquidity', message: err.message, legIndex: err.legIndex });
  }
  if (err instanceof InsufficientMarginError) {
    return reply.status(422).send({
      error: 'insufficient_margin',
      message: err.message,
      requiredUsd: err.requiredUsd,
      availableUsd: err.availableUsd,
      bufferUsd: err.bufferUsd,
    });
  }
  if (err instanceof MarginCheckUnavailableError) {
    return reply.status(422).send({
      error: 'margin_check_unavailable',
      message: err.message,
      legIndex: err.legIndex,
      reason: err.reason,
    });
  }
  if (err instanceof InvalidOrderError) {
    return reply.status(400).send({ error: 'invalid_order', message: err.message });
  }
  if (err instanceof PaperCommitIndeterminateError) {
    req.log.error({ accountId: req.user?.accountId }, 'paper commit outcome indeterminate');
    return reply.status(500).send({
      error: 'commit_indeterminate',
      message: 'The result is unknown. Reload before retrying; do not resubmit blindly.',
    });
  }
  if (err instanceof CommittedReadError) {
    req.log.warn({ err: String(err.causeError) }, 'paper command committed but result read failed');
    return reply.status(500).send({ error: 'committed_read_failed', message: err.message });
  }
  if (err instanceof PaperPersistenceError) {
    req.log.error({ sqlState: err.sqlState }, 'paper persistence failed');
    return reply.status(500).send({ error: 'persistence_error', message: 'Paper persistence failed' });
  }
  if (err instanceof TradingError) {
    return reply.status(500).send({ error: err.code, message: err.message });
  }
  return null;
}
