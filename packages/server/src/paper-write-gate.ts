import type { FastifyReply } from 'fastify';

export const PAPER_WRITE_MODES = ['halt', 'allowlist', 'all'] as const;
export type PaperWriteMode = (typeof PAPER_WRITE_MODES)[number];

export interface PaperWriteGateConfig {
  mode: PaperWriteMode;
  configVersion: string;
  allowlist: ReadonlySet<string>;
}

export interface PaperWriteGateHealth {
  mode: PaperWriteMode;
  configVersion: string;
  allowlistCount: number;
}

export class PaperWritesHaltedError extends Error {
  readonly code = 'paper_writes_halted';
  readonly statusCode = 503;

  constructor() {
    super('Paper account writes are temporarily halted');
    this.name = 'PaperWritesHaltedError';
  }
}

export class PaperWriteGateConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaperWriteGateConfigError';
  }
}

type Env = Readonly<Record<string, string | undefined>>;

// The atomic artifact never falls back to legacy writes: a missing, legacy,
// or unknown mode fails startup so a rollback can only select halt.
export function resolvePaperWriteGate(env: Env): PaperWriteGateConfig {
  const mode = env['PAPER_ATOMIC_WRITES_MODE']?.trim() ?? '';
  if (!isPaperWriteMode(mode)) {
    throw new PaperWriteGateConfigError(
      `PAPER_ATOMIC_WRITES_MODE must be one of ${PAPER_WRITE_MODES.join(', ')} (legacy is not supported by this build)`,
    );
  }
  const rawVersion = env['PAPER_ATOMIC_WRITES_CONFIG_VERSION']?.trim();
  if (!rawVersion) {
    throw new PaperWriteGateConfigError('PAPER_ATOMIC_WRITES_CONFIG_VERSION is required');
  }
  const allowlist = new Set(
    (env['PAPER_ATOMIC_WRITES_ALLOWLIST'] ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0),
  );
  if (mode === 'allowlist' && allowlist.size === 0) {
    throw new PaperWriteGateConfigError(
      'PAPER_ATOMIC_WRITES_ALLOWLIST must name at least one account in allowlist mode',
    );
  }
  return { mode, configVersion: rawVersion, allowlist };
}

// Without DATABASE_URL no Paper write can happen, so the gate stays halted
// instead of demanding configuration.
export const NO_PERSISTENCE_GATE: PaperWriteGateConfig = {
  mode: 'halt',
  configVersion: 'no-persistence',
  allowlist: new Set(),
};

export function resolveStartupPaperWriteGate(env: Env): PaperWriteGateConfig {
  return env['DATABASE_URL'] ? resolvePaperWriteGate(env) : NO_PERSISTENCE_GATE;
}

function isPaperWriteMode(value: string): value is PaperWriteMode {
  return (PAPER_WRITE_MODES as readonly string[]).includes(value);
}

let active: PaperWriteGateConfig = resolveStartupPaperWriteGate(process.env);

export function configurePaperWriteGate(config: PaperWriteGateConfig): void {
  active = config;
}

export function paperWriteGateConfig(): PaperWriteGateConfig {
  return active;
}

// Writers that span accounts (funded settlement) pass no account and run only
// in `all` mode.
export function paperWritesAllowed(accountId?: string): boolean {
  if (active.mode === 'all') return true;
  if (active.mode === 'allowlist') return accountId !== undefined && active.allowlist.has(accountId);
  return false;
}

export function assertPaperWritesAllowed(accountId?: string): void {
  if (!paperWritesAllowed(accountId)) throw new PaperWritesHaltedError();
}

export function paperWriteGateHealth(): PaperWriteGateHealth {
  return {
    mode: active.mode,
    configVersion: active.configVersion,
    allowlistCount: active.allowlist.size,
  };
}

export function sendPaperWritesHalted(reply: FastifyReply): FastifyReply {
  return reply.status(503).send({
    error: 'paper_writes_halted',
    message: 'Paper account writes are temporarily halted',
  });
}
