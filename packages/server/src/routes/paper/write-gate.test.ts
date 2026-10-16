import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const { store, writers, executor, events, fundedEngine } = vi.hoisted(() => {
  const fn = () => vi.fn(async () => {});
  return {
    store: {
      enabled: true,
      ensureAccount: fn(),
      resetAccount: fn(),
      getAccount: vi.fn(async () => null),
      insertOrder: fn(),
      updateOrder: fn(),
      insertFills: fn(),
      upsertPosition: fn(),
      appendCashLedger: fn(),
      insertTrade: fn(),
      updateTrade: fn(),
      insertTradeOrder: fn(),
      upsertTradePosition: fn(),
      insertTradeNote: fn(),
      insertTradeActivity: fn(),
      listTrades: vi.fn(async () => []),
      listExpiredOpenPositions: vi.fn(async () => []),
    },
    writers: {
      createTrade: vi.fn(),
      addTradeNote: vi.fn(),
      closeTrade: vi.fn(),
      reduceTrade: vi.fn(),
      settleExpiredPositionsForAccount: vi.fn(async () => ({
        fillsCount: 0,
        settledTradeIds: [],
        skipped: [],
      })),
      listTradeSummaries: vi.fn(async () => []),
      getTradeDetailOrThrow: vi.fn(),
      getPaperOverview: vi.fn(async () => ({})),
    },
    executor: {
      placeOrder: vi.fn(async () => ({ order: null, fills: [], stateVersion: '1' })),
      initializeAccount: vi.fn(async () => ({ status: 'already_initialized', account: {} })),
    },
    events: { emitOrder: vi.fn(), emitTrade: vi.fn(), emitActivity: vi.fn() },
    fundedEngine: {
      startRun: vi.fn(),
      withdrawRun: vi.fn(),
      settleAllActive: vi.fn(async () => 0),
      getRun: vi.fn(),
    },
  };
});

vi.mock('../../trading-services.js', () => ({
  paperTradingStore: store,
  orderRepository: { listOrders: vi.fn(async () => []) },
  getAccount: vi.fn(async () => null),
  requireAtomicPaperExecutor: () => executor,
}));

vi.mock('../../user-service.js', () => ({
  authorizeAccountScope: vi.fn(async () => 'acct_1'),
  AccountScopeError: class AccountScopeError extends Error {
    readonly statusCode = 403;
  },
}));

vi.mock('./workspace.js', () => writers);
vi.mock('./events.js', () => ({ paperEvents: events }));
vi.mock('../../settlement-service.js', () => ({ resolveSettlementSpot: vi.fn() }));
vi.mock('../../funded-services.js', () => ({
  fundedEngine,
  fundedStore: { listRunsForUser: vi.fn(async () => []), getRun: vi.fn() },
}));

import {
  configurePaperWriteGate,
  NO_PERSISTENCE_GATE,
  resolvePaperWriteGate,
} from '../../paper-write-gate.js';
import { fundedAdminRoute } from '../funded/admin.js';
import { fundedRunsRoute } from '../funded/runs.js';
import { paperAccountRoute } from './account.js';
import { paperOrdersRoute } from './orders.js';
import { paperSettleRoute } from './settle.js';
import { paperTradesRoute } from './trades.js';

const ORDER = {
  legs: [
    {
      side: 'buy',
      optionRight: 'call',
      underlying: 'BTC',
      expiry: '2026-12-25',
      strike: 100_000,
      quantity: 1,
    },
  ],
  venueFilter: [],
};

const MUTATIONS: Array<{ name: string; url: string; payload?: unknown; headers?: Record<string, string> }> = [
  { name: 'place order', url: '/api/paper/orders', payload: ORDER },
  { name: 'open trade', url: '/api/paper/trades', payload: { order: ORDER } },
  {
    name: 'add note',
    url: '/api/paper/trades/trd_1/notes',
    payload: { kind: 'thesis', content: 'note', tags: [] },
  },
  { name: 'close trade', url: '/api/paper/trades/trd_1/actions/close' },
  {
    name: 'reduce trade',
    url: '/api/paper/trades/trd_1/actions/reduce',
    payload: { fraction: 0.5 },
  },
  { name: 'init/reset account', url: '/api/paper/account/init', payload: { initialCashUsd: 10_000 } },
  { name: 'settle now', url: '/api/paper/settle-now' },
  { name: 'start funded run', url: '/api/funded/runs', payload: { templateId: 'tmpl_1' } },
  { name: 'withdraw funded run', url: '/api/funded/runs/run_1/withdraw' },
  {
    name: 'admin funded settle',
    url: '/api/funded/admin/settle',
    headers: { 'x-funded-admin-token': 'admin' },
  },
];

async function buildApp() {
  const app = Fastify({ logger: false });
  for (const route of [
    paperOrdersRoute,
    paperTradesRoute,
    paperAccountRoute,
    paperSettleRoute,
    fundedRunsRoute,
    fundedAdminRoute,
  ]) {
    await app.register(route, { prefix: '/api' });
  }
  await app.ready();
  return app;
}

describe('Paper write gate', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    process.env['FUNDED_ADMIN_TOKEN'] = 'admin';
    configurePaperWriteGate(gate('halt'));
    app = await buildApp();
  });

  afterAll(async () => {
    configurePaperWriteGate(NO_PERSISTENCE_GATE);
    delete process.env['FUNDED_ADMIN_TOKEN'];
    await app.close();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each(MUTATIONS)('halt rejects $name with 503 and no write', async ({ url, payload, headers }) => {
    const res = await app.inject({
      method: 'POST',
      url,
      ...(payload !== undefined ? { payload } : {}),
      ...(headers ? { headers } : {}),
    });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'paper_writes_halted' });

    for (const [name, method] of Object.entries(store)) {
      if (typeof method === 'function' && !name.startsWith('get') && !name.startsWith('list')) {
        expect(method, `store.${name}`).not.toHaveBeenCalled();
      }
    }
    expect(executor.placeOrder).not.toHaveBeenCalled();
    expect(executor.initializeAccount).not.toHaveBeenCalled();
    for (const name of ['createTrade', 'addTradeNote', 'closeTrade', 'reduceTrade'] as const) {
      expect(writers[name]).not.toHaveBeenCalled();
    }
    expect(writers.settleExpiredPositionsForAccount).not.toHaveBeenCalled();
    expect(fundedEngine.startRun).not.toHaveBeenCalled();
    expect(fundedEngine.withdrawRun).not.toHaveBeenCalled();
    expect(fundedEngine.settleAllActive).not.toHaveBeenCalled();
    expect(events.emitOrder).not.toHaveBeenCalled();
  });

  it('halt keeps reads available', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/paper/trades' });
    expect(res.statusCode).toBe(200);
    expect(writers.listTradeSummaries).toHaveBeenCalledOnce();
  });

  it('all mode lets the same mutation reach its writer', async () => {
    configurePaperWriteGate(gate('all'));
    try {
      const res = await app.inject({ method: 'POST', url: '/api/paper/settle-now' });
      expect(res.statusCode).toBe(200);
      expect(writers.settleExpiredPositionsForAccount).toHaveBeenCalledOnce();
    } finally {
      configurePaperWriteGate(gate('halt'));
    }
  });

  it('allowlist admits only listed accounts and never falls back to legacy writes', async () => {
    try {
      configurePaperWriteGate(gate('allowlist', 'acct_other'));
      const blocked = await app.inject({ method: 'POST', url: '/api/paper/orders', payload: ORDER });
      expect(blocked.statusCode).toBe(503);
      expect(executor.placeOrder).not.toHaveBeenCalled();

      configurePaperWriteGate(gate('allowlist', 'acct_1'));
      const allowed = await app.inject({ method: 'POST', url: '/api/paper/orders', payload: ORDER });
      expect(executor.placeOrder).toHaveBeenCalledOnce();
      expect(allowed.statusCode).not.toBe(503);
    } finally {
      configurePaperWriteGate(gate('halt'));
    }
  });

  it('refuses to reset an existing account without writing', async () => {
    configurePaperWriteGate(gate('all'));
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/paper/account/init',
        payload: { initialCashUsd: 10_000 },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'reset_disabled' });
      expect(store.resetAccount).not.toHaveBeenCalled();
    } finally {
      configurePaperWriteGate(gate('halt'));
    }
  });
});

function gate(mode: 'halt' | 'allowlist' | 'all', allowlist = '') {
  return resolvePaperWriteGate({
    PAPER_ATOMIC_WRITES_MODE: mode,
    PAPER_ATOMIC_WRITES_CONFIG_VERSION: 'test',
    PAPER_ATOMIC_WRITES_ALLOWLIST: allowlist,
  });
}
