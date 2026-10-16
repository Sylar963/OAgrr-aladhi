import type { FastifyReply } from 'fastify';

export const PAPER_WRITE_MODES = ['legacy', 'halt'] as const;
export type PaperWriteMode = (typeof PAPER_WRITE_MODES)[number];

export interface PaperWriteGateConfig {
  mode: PaperWriteMode;
  configVersion: string | null;
  allowlist: ReadonlySet<string>;
}

export interface PaperWriteGateHealth {
  mode: PaperWriteMode;
  configVersion: string | null;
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

export function resolvePaperWriteGate(env: Env): PaperWriteGateConfig {
  const rawMode = env['PAPER_ATOMIC_WRITES_MODE']?.trim();
  const mode = rawMode === undefined || rawMode === '' ? 'legacy' : rawMode;
  if (!isPaperWriteMode(mode)) {
    throw new PaperWriteGateConfigError(
      `PAPER_ATOMIC_WRITES_MODE must be one of ${PAPER_WRITE_MODES.join(', ')}`,
    );
  }
  const rawVersion = env['PAPER_ATOMIC_WRITES_CONFIG_VERSION']?.trim();
  const configVersion = rawVersion ? rawVersion : null;
  if (mode !== 'legacy' && configVersion === null) {
    throw new PaperWriteGateConfigError(
      'PAPER_ATOMIC_WRITES_CONFIG_VERSION is required when PAPER_ATOMIC_WRITES_MODE is not legacy',
    );
  }
  const allowlist = new Set(
    (env['PAPER_ATOMIC_WRITES_ALLOWLIST'] ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0),
  );
  return { mode, configVersion, allowlist };
}

function isPaperWriteMode(value: string): value is PaperWriteMode {
  return (PAPER_WRITE_MODES as readonly string[]).includes(value);
}

let active: PaperWriteGateConfig = resolvePaperWriteGate(process.env);

export function configurePaperWriteGate(config: PaperWriteGateConfig): void {
  active = config;
}

export function paperWriteGateConfig(): PaperWriteGateConfig {
  return active;
}

export function paperWritesAllowed(_accountId?: string): boolean {
  return active.mode === 'legacy';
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
