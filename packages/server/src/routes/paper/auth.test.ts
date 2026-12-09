import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = {
  syncResult: null as { accountId: string; clerkUserId: string } | null,
  syncError: null as Error | null,
};

vi.mock('../../user-service.js', () => ({
  getUserByToken: vi.fn(async () => null),
  syncUser: vi.fn(async () => {
    if (state.syncError) throw state.syncError;
    return state.syncResult;
  }),
}));

vi.mock('../../derive-position-store.js', () => ({
  derivePositionStore: { disconnect: vi.fn(async () => {}) },
}));
vi.mock('../../thalex-position-store.js', () => ({
  thalexPositionStore: { disconnect: vi.fn(async () => {}) },
}));
vi.mock('../../paradex-position-store.js', () => ({
  paradexPositionStore: { disconnect: vi.fn(async () => {}) },
}));

beforeEach(() => {
  vi.resetModules();
  state.syncResult = null;
  state.syncError = null;
});

async function buildApp() {
  const { paperAuthRoute } = await import('./auth.js');
  const app = Fastify();
  await app.register(paperAuthRoute, { prefix: '/api' });
  await app.ready();
  return app;
}

describe('POST /api/paper/auth/sync', () => {
  it('returns accountId for a valid token', async () => {
    state.syncResult = { accountId: 'acct_1', clerkUserId: 'user_1' };
    const app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/paper/auth/sync',
      headers: { authorization: 'Bearer good' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ accountId: 'acct_1', clerkUserId: 'user_1' });
    await app.close();
  });

  it('401s for a missing/invalid token', async () => {
    state.syncResult = null;
    const app = await buildApp();
    const res = await app.inject({ method: 'POST', url: '/api/paper/auth/sync' });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it('503s when first sign-in provisioning is halted', async () => {
    const { PaperWritesHaltedError } = await import('../../paper-write-gate.js');
    state.syncError = new PaperWritesHaltedError();
    const app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/paper/auth/sync',
      headers: { authorization: 'Bearer good' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'paper_writes_halted' });
    await app.close();
  });
});
