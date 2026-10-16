import { TradingError } from '../book/errors.js';

export type PaperRetryReason =
  | 'version_conflict'
  | 'stale_input'
  | 'serialization'
  | 'deadlock'
  | 'lock_timeout';

export class PaperConflictError extends TradingError {
  constructor(readonly reason: PaperRetryReason) {
    super('Paper account is busy; retry the command', 'PAPER_CONFLICT');
    this.name = 'PaperConflictError';
  }
}

export class PaperAccountMissingError extends TradingError {
  constructor() {
    super('Paper account is not initialized', 'ACCOUNT_MISSING');
    this.name = 'PaperAccountMissingError';
  }
}

export class TradeNotFoundError extends TradingError {
  constructor() {
    super('Trade not found', 'TRADE_NOT_FOUND');
    this.name = 'TradeNotFoundError';
  }
}

export class TradeFlatError extends TradingError {
  constructor() {
    super('Trade is already flat', 'TRADE_FLAT');
    this.name = 'TradeFlatError';
  }
}

export class ResetDisabledError extends TradingError {
  constructor() {
    super('Paper account reset is disabled while atomic writes are active', 'RESET_DISABLED');
    this.name = 'ResetDisabledError';
  }
}
