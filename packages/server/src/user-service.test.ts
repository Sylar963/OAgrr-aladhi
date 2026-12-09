import type { FastifyReply, FastifyRequest } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  dbEnabled: false,
  identity: null as {
    clerkUserId: string;
    email: string | null;
    displayName: string | null;
  } | null,
  existingResult: null as {
    id: string;
    defaultAccountId: string | null;
    displayName: string | null;
  } | null,
  provisionResult: null as {
    id: string;
    defaultAccountId: string | null;
    displayName: string | null;
  } | null,
};

const { fundedStoreMock } = vi.hoisted(() => ({
  fundedStoreMock: { enabled: true as boolean, listRunsForUser: vi.fn() },
}));

vi.mock('./clerk-verifier.js', () => ({
  verifyClerkToken: vi.fn(async () => state.identity),
}));

vi.mock('./trading-services.js', () => ({
  paperTradingStore: {
    get enabled() {
      return state.dbEnabled;
    },
    ensureAccount: vi.fn(async () => {}),
  },
  usersStore: {
    get enabled() {
      return state.dbEnabled;
    },
    getByClerkId: vi.fn(async () => state.existingResult),
    upsertByClerkId: vi.fn(async () => state.existingResult),
    provisionByClerkId: vi.fn(async () => state.provisionResult),
  },
}));

vi.mock('./funded-services.js', () => ({ fundedStore: fundedStoreMock }));

vi.mock('./paper-write-gate.js', () => ({ assertPaperWritesAllowed: vi.fn() }));

function fakeReq(headers: Record<string, string>): FastifyRequest {
  return { headers, url: '/api/paper/positions' } as unknown as FastifyRequest;
}
function fakeReply(): FastifyReply & { _status: number; _body: unknown } {
  const r = {
    _status: 200,
    _body: undefined as unknown,
    status(code: number) {
      r._status = code;
      return r;
    },
    send(body: unknown) {
      r._body = body;
      return r;
    },
  };
  return r as unknown as FastifyReply & { _status: number; _body: unknown };
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  state.dbEnabled = false;
  state.identity = null;
  state.existingResult = null;
  state.provisionResult = null;
});

describe('requireUser (no-DB fallback)', () => {
  it('resolves without auth when DB is disabled and the dev bypass is set', async () => {
    vi.stubEnv('AUTH_DEV_BYPASS', '1');
    const { requireUser } = await import('./user-service.js');
    const reply = fakeReply();
    await requireUser()(fakeReq({}), reply);
    expect(reply._status).toBe(200);
  });

  it('401s when DB is disabled but the dev bypass is not set', async () => {
    vi.stubEnv('AUTH_DEV_BYPASS', '');
    const { requireUser } = await import('./user-service.js');
    const reply = fakeReply();
    await requireUser()(fakeReq({}), reply);
    expect(reply._status).toBe(401);
  });

  it('ignores the dev bypass in production', async () => {
    vi.stubEnv('AUTH_DEV_BYPASS', '1');
    vi.stubEnv('NODE_ENV', 'production');
    const { requireUser } = await import('./user-service.js');
    const reply = fakeReply();
    await requireUser()(fakeReq({}), reply);
    expect(reply._status).toBe(401);
  });
});

describe('requireUser (DB enabled)', () => {
  it('401s when no Bearer token', async () => {
    state.dbEnabled = true;
    const { requireUser } = await import('./user-service.js');
    const reply = fakeReply();
    await requireUser()(fakeReq({}), reply);
    expect(reply._status).toBe(401);
  });

  it('resolves and sets request.user for a valid token', async () => {
    state.dbEnabled = true;
    state.identity = { clerkUserId: 'user_1', email: 'a@b.co', displayName: 'A' };
    state.existingResult = { id: 'usr_1', defaultAccountId: 'acct_1', displayName: 'A' };
    const { requireUser } = await import('./user-service.js');
    const req = fakeReq({ authorization: 'Bearer good' });
    const reply = fakeReply();
    await requireUser()(req, reply);
    expect(reply._status).toBe(200);
    expect(req.user).toEqual({
      id: 'usr_1',
      clerkUserId: 'user_1',
      accountId: 'acct_1',
      label: 'A',
    });
  });

  it('401s for an invalid token', async () => {
    state.dbEnabled = true;
    state.identity = null;
    const { requireUser } = await import('./user-service.js');
    const reply = fakeReply();
    await requireUser()(fakeReq({ authorization: 'Bearer bad' }), reply);
    expect(reply._status).toBe(401);
  });
});

describe('syncUser', () => {
  it('returns null for an invalid token', async () => {
    state.dbEnabled = true;
    state.identity = null;
    const { syncUser } = await import('./user-service.js');
    expect(await syncUser('bad')).toBeNull();
  });

  it('upserts and returns accountId for a valid token', async () => {
    state.dbEnabled = true;
    state.identity = { clerkUserId: 'user_1', email: 'a@b.co', displayName: 'A' };
    state.provisionResult = { id: 'usr_1', defaultAccountId: 'acct_1', displayName: 'A' };
    const { syncUser } = await import('./user-service.js');
    expect(await syncUser('good')).toEqual({ accountId: 'acct_1', clerkUserId: 'user_1' });
  });
});

function scopeReq(
  user?: { id: string; accountId: string; label: string },
  accountId?: string,
): FastifyRequest {
  return {
    user,
    query: accountId ? { accountId } : {},
    headers: {},
  } as unknown as FastifyRequest;
}

describe('authorizeAccountScope', () => {
  beforeEach(() => {
    state.dbEnabled = false;
    fundedStoreMock.enabled = true;
    fundedStoreMock.listRunsForUser.mockReset();
  });

  it('falls back to DEFAULT_ACCOUNT_ID under the dev bypass when there is no user', async () => {
    vi.stubEnv('AUTH_DEV_BYPASS', '1');
    const { authorizeAccountScope } = await import('./user-service.js');
    const id = await authorizeAccountScope(scopeReq(), undefined);
    expect(id).toBe('paper-default');
  });

  it('refuses to resolve an anonymous request without the dev bypass', async () => {
    vi.stubEnv('AUTH_DEV_BYPASS', '');
    const { authorizeAccountScope } = await import('./user-service.js');
    await expect(authorizeAccountScope(scopeReq(), undefined)).rejects.toThrow(
      'without authenticated user',
    );
  });

  it('returns the user default when no scope is requested', async () => {
    state.dbEnabled = true;
    const { authorizeAccountScope } = await import('./user-service.js');
    const id = await authorizeAccountScope(
      scopeReq({ id: 'u1', accountId: 'acct_default', label: 'a' }),
      undefined,
    );
    expect(id).toBe('acct_default');
  });

  it('allows a funded-run account owned by the user', async () => {
    state.dbEnabled = true;
    fundedStoreMock.listRunsForUser.mockResolvedValue([
      { paperAccountId: 'acct_run1', userId: 'u1' },
    ]);
    const { authorizeAccountScope } = await import('./user-service.js');
    const id = await authorizeAccountScope(
      scopeReq({ id: 'u1', accountId: 'acct_default', label: 'a' }, 'acct_run1'),
      'acct_run1',
    );
    expect(id).toBe('acct_run1');
  });

  it('throws 403 for a foreign account', async () => {
    state.dbEnabled = true;
    fundedStoreMock.listRunsForUser.mockResolvedValue([
      { paperAccountId: 'acct_run1', userId: 'u1' },
    ]);
    const { authorizeAccountScope } = await import('./user-service.js');
    await expect(
      authorizeAccountScope(
        scopeReq({ id: 'u1', accountId: 'acct_default', label: 'a' }, 'acct_foreign'),
        'acct_foreign',
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
