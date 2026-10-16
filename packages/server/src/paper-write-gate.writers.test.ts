import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  listAllAccountIdsWithOpenPositions: vi.fn(async () => ['acct_1', 'acct_2']),
  settleExpiredPositionsForAccount: vi.fn(async () => ({
    fillsCount: 0,
    settledTradeIds: [],
    skipped: [],
  })),
  verifyClerkToken: vi.fn(),
  getByClerkId: vi.fn(),
  provisionByClerkId: vi.fn(),
  settleAllActive: vi.fn(async () => 0),
}));

vi.mock('@oggregator/core', () => ({ fetchGateioSettlement: vi.fn() }));
vi.mock('./services.js', () => ({ spotService: { getSnapshot: vi.fn() } }));
vi.mock('./trading-services.js', () => ({
  paperTradingStore: {
    enabled: true,
    listAllAccountIdsWithOpenPositions: mocks.listAllAccountIdsWithOpenPositions,
  },
  usersStore: { getByClerkId: mocks.getByClerkId, provisionByClerkId: mocks.provisionByClerkId },
}));
vi.mock('./routes/paper/workspace.js', () => ({
  settleExpiredPositionsForAccount: mocks.settleExpiredPositionsForAccount,
}));
vi.mock('./clerk-verifier.js', () => ({ verifyClerkToken: mocks.verifyClerkToken }));
vi.mock('./funded-services.js', () => ({
  fundedStore: { enabled: false },
  fundedEngine: { settleAllActive: mocks.settleAllActive },
  isFundedEnabled: () => true,
}));

const { configurePaperWriteGate, NO_PERSISTENCE_GATE, resolvePaperWriteGate, PaperWritesHaltedError } =
  await import('./paper-write-gate.js');
const { runSettlementOnce } = await import('./settlement-service.js');
const { runFundedSettlement } = await import('./funded-settlement-job.js');
const { getUserByToken } = await import('./user-service.js');

const log = { info: vi.fn(), warn: vi.fn() } as unknown as FastifyBaseLogger;

beforeAll(() => {
  configurePaperWriteGate(
    resolvePaperWriteGate({
      PAPER_ATOMIC_WRITES_MODE: 'halt',
      PAPER_ATOMIC_WRITES_CONFIG_VERSION: 'test-halt',
    }),
  );
});

afterAll(() => {
  configurePaperWriteGate(NO_PERSISTENCE_GATE);
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('background Paper writers under halt', () => {
  it('the settlement timer settles no account', async () => {
    await runSettlementOnce(log, new Date('2026-10-16T08:05:00Z'));
    expect(mocks.settleExpiredPositionsForAccount).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith(
      { accountId: 'acct_1' },
      'settlement skipped: paper writes halted',
    );
  });

  it('the funded settlement job does not start a run', async () => {
    await runFundedSettlement(log, new Date('2026-10-16T08:00:00Z'));
    expect(mocks.settleAllActive).not.toHaveBeenCalled();
  });
});

describe('first sign-in provisioning under halt', () => {
  it('refuses to create a Paper account for a new user', async () => {
    mocks.verifyClerkToken.mockResolvedValue({
      clerkUserId: 'user_new',
      email: null,
      displayName: null,
    });
    mocks.getByClerkId.mockResolvedValue(null);
    await expect(getUserByToken('jwt')).rejects.toBeInstanceOf(PaperWritesHaltedError);
    expect(mocks.provisionByClerkId).not.toHaveBeenCalled();
  });

  it('still resolves an existing user without writing', async () => {
    mocks.verifyClerkToken.mockResolvedValue({
      clerkUserId: 'user_old',
      email: 'a@b.c',
      displayName: 'Ann',
    });
    mocks.getByClerkId.mockResolvedValue({ id: 'u1', defaultAccountId: 'acct_1', displayName: 'Ann' });
    await expect(getUserByToken('jwt')).resolves.toMatchObject({ accountId: 'acct_1' });
    expect(mocks.provisionByClerkId).not.toHaveBeenCalled();
  });
});
