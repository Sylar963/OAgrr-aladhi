import { randomUUID } from 'node:crypto';
import { type FundedStore, NoopFundedStore, PostgresFundedStore } from '@oggregator/db';
import { FundedEngine } from '@oggregator/funded';
import { assertPaperWritesAllowed } from './paper-write-gate.js';
import { pnlService, requireAtomicPaperExecutor } from './trading-services.js';

const FUNDED_ACTOR = { kind: 'funded', id: 'funded-engine' } as const;

const databaseUrl = process.env['DATABASE_URL'];

export const fundedStore: FundedStore = databaseUrl
  ? PostgresFundedStore.fromConnectionString(databaseUrl)
  : new NoopFundedStore();

export function isFundedEnabled(): boolean {
  const v = process.env['FUNDED_PROGRAM_ENABLED'];
  return v === '1' || v === 'true';
}

async function ensureFundedAccount(accountId: string, initialCashUsd: number): Promise<void> {
  assertPaperWritesAllowed(accountId);
  await requireAtomicPaperExecutor().initializeAccount({
    id: accountId,
    label: `Funded ${accountId}`,
    initialCashUsd,
    createdAt: new Date(),
    actor: FUNDED_ACTOR,
  });
}

// A Paper commit followed by a funded-store failure is a cross-store workflow
// failure; the engine must not resubmit the close automatically.
async function closeAllFundedPositions(accountId: string): Promise<void> {
  assertPaperWritesAllowed(accountId);
  await requireAtomicPaperExecutor().closeAllPositions({ accountId, actor: FUNDED_ACTOR });
}

export const fundedEngine = new FundedEngine({
  store: fundedStore,
  equitySnapshot: async (paperAccountId: string) => {
    const snap = await pnlService.snapshot(paperAccountId);
    return snap.equityUsd;
  },
  ensureAccount: ensureFundedAccount,
  closeAllPositions: closeAllFundedPositions,
  newId: (prefix: string) => `${prefix}_${randomUUID()}`,
  now: () => new Date(),
});
