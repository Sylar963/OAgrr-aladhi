import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  PaperAccountOwnershipError,
  type PaperAccountTransaction,
  PaperTransactionInvalidatedError,
  PostgresPaperAccountTransactions,
} from './paper-account-transaction.js';
import type { PaperOrderRow } from './paper-trading-store.js';
import { createIsolatedDatabase, type IsolatedDatabase } from './test-support/pg-harness.js';

const USER = { kind: 'user', id: 'usr_1' } as const;
const T0 = new Date('2026-10-16T00:00:00Z');

let db: IsolatedDatabase;
let txs: PostgresPaperAccountTransactions;

beforeAll(async () => {
  db = await createIsolatedDatabase();
  txs = new PostgresPaperAccountTransactions(db.pool, {
    lockTimeoutMs: 300,
    statementTimeoutMs: 5_000,
  });
});

afterAll(async () => {
  await db.drop();
});

let seq = 0;
async function freshAccount(): Promise<string> {
  seq += 1;
  const id = `acct_${seq}`;
  const result = await txs.initializeAccount({
    id,
    label: id,
    initialCashUsd: 100_000,
    createdAt: T0,
    actor: { kind: 'auth', id: 'usr_1' },
  });
  expect(result.status).toBe('created');
  return id;
}

function order(accountId: string, id: string): PaperOrderRow {
  return {
    id,
    clientOrderId: `c_${id}`,
    accountId,
    mode: 'paper',
    kind: 'market',
    status: 'filled',
    legs: [],
    submittedAt: T0,
    filledAt: T0,
    rejectionReason: null,
    totalDebitUsd: 0,
  };
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const res = await db.pool.query<{ n: string }>(`SELECT COUNT(*)::text AS n FROM (${sql}) q`, params);
  return Number(res.rows[0]!.n);
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let accountId: string;
beforeEach(async () => {
  accountId = await freshAccount();
});

describe('initializeAccount', () => {
  it('creates version zero with an actor-attributed init row referencing its activity', async () => {
    const rows = await db.pool.query(
      `SELECT c.ref_id, c.account_state_version::text AS v, c.actor_kind, c.actor_id, a.kind
       FROM paper_cash_ledger c
       JOIN paper_trade_activity a ON a.id::text = c.ref_id
       WHERE c.account_id = $1 AND c.reason = 'init'`,
      [accountId],
    );
    expect(rows.rows).toEqual([
      expect.objectContaining({ v: '0', actor_kind: 'auth', actor_id: 'usr_1', kind: 'account_initialized' }),
    ]);
    expect(await txs.readAccountVersion(accountId)).toBe('0');
  });

  it('lets exactly one concurrent initializer win', async () => {
    const input = {
      id: 'acct_race',
      label: 'race',
      initialCashUsd: 50_000,
      createdAt: T0,
      actor: { kind: 'auth', id: 'usr_r' } as const,
    };
    const results = await Promise.all(
      Array.from({ length: 8 }, () => txs.initializeAccount(input)),
    );
    expect(results.filter((r) => r.status === 'created')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'already_initialized')).toHaveLength(7);
    expect(
      await count(`SELECT 1 FROM paper_cash_ledger WHERE account_id = 'acct_race' AND reason = 'init'`),
    ).toBe(1);
  });
});

describe('withAccountTransaction', () => {
  it('commits audit-stamped rows and advances the version once', async () => {
    const result = await txs.withAccountTransaction(
      { accountId, expectedVersion: '0', actor: USER },
      async (tx) => {
        await tx.insertOrder(order(accountId, `ord_${accountId}`));
        await tx.insertActivity({ tradeId: null, kind: 'order_filled', summary: 's', payload: {}, ts: T0 });
        return tx.nextVersion;
      },
    );
    expect(result).toEqual({ status: 'committed', value: '1', stateVersion: '1', changed: true });
    const stamped = await db.pool.query(
      `SELECT account_state_version::text AS v, actor_kind, actor_id FROM paper_orders WHERE account_id = $1`,
      [accountId],
    );
    expect(stamped.rows).toEqual([{ v: '1', actor_kind: 'user', actor_id: 'usr_1' }]);
  });

  it('does not advance the version when nothing was written', async () => {
    const result = await txs.withAccountTransaction(
      { accountId, expectedVersion: 'any', actor: USER },
      async (tx) => tx.listPositions(),
    );
    expect(result).toMatchObject({ status: 'committed', stateVersion: '0', changed: false });
    expect(await txs.readAccountVersion(accountId)).toBe('0');
  });

  it('returns version_conflict without writing when the expected version is stale', async () => {
    let ran = false;
    const result = await txs.withAccountTransaction(
      { accountId, expectedVersion: '7', actor: USER },
      async () => {
        ran = true;
      },
    );
    expect(result).toEqual({ status: 'conflict', reason: 'version_conflict' });
    expect(ran).toBe(false);
  });

  it('returns account_missing for an unknown account', async () => {
    const result = await txs.withAccountTransaction(
      { accountId: 'acct_nope', expectedVersion: 'any', actor: USER },
      async () => undefined,
    );
    expect(result).toEqual({ status: 'conflict', reason: 'account_missing' });
  });

  it('rolls every write back when the callback throws', async () => {
    await expect(
      txs.withAccountTransaction({ accountId, expectedVersion: 'any', actor: USER }, async (tx) => {
        await tx.insertOrder(order(accountId, `ord_fail_${accountId}`));
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await count('SELECT 1 FROM paper_orders WHERE account_id = $1', [accountId])).toBe(0);
    expect(await txs.readAccountVersion(accountId)).toBe('0');
  });

  it('maps an explicit stale-input abort to a typed conflict and rolls back', async () => {
    const result = await txs.withAccountTransaction(
      { accountId, expectedVersion: 'any', actor: USER },
      async (tx) => {
        await tx.insertOrder(order(accountId, `ord_stale_${accountId}`));
        tx.abort('stale_input');
      },
    );
    expect(result).toEqual({ status: 'conflict', reason: 'stale_input' });
    expect(await count('SELECT 1 FROM paper_orders WHERE account_id = $1', [accountId])).toBe(0);
  });

  it('invalidates the scoped store after the callback settles', async () => {
    let captured: PaperAccountTransaction | null = null;
    await txs.withAccountTransaction({ accountId, expectedVersion: 'any', actor: USER }, async (tx) => {
      captured = tx;
    });
    await expect(captured!.listPositions()).rejects.toBeInstanceOf(PaperTransactionInvalidatedError);
    await expect(captured!.insertOrder(order(accountId, 'ord_late'))).rejects.toBeInstanceOf(
      PaperTransactionInvalidatedError,
    );
  });

  it('rejects rows owned by another account', async () => {
    const other = await freshAccount();
    await db.pool.query(
      `INSERT INTO paper_trades (id, account_id, underlying, label, strategy_name, status, opened_at)
       VALUES ($1, $2, 'BTC', 'x', 'x', 'open', now())`,
      [`trd_${other}`, other],
    );
    const attempts: Array<(tx: PaperAccountTransaction) => Promise<unknown>> = [
      (tx) => tx.insertOrder(order(other, `ord_x_${other}`)),
      (tx) =>
        tx.insertTradeNote({
          id: 'ptn_x',
          tradeId: `trd_${other}`,
          kind: 'note',
          content: 'x',
          tags: [],
          createdAt: T0,
        }),
      (tx) => tx.listTradePositions(`trd_${other}`),
      (tx) => tx.appendFillCash([{ fillId: 'fil_not_mine', deltaUsd: 1, ts: T0 }]),
    ];
    for (const attempt of attempts) {
      await expect(
        txs.withAccountTransaction({ accountId, expectedVersion: 'any', actor: USER }, attempt),
      ).rejects.toBeInstanceOf(PaperAccountOwnershipError);
    }
    expect(
      await txs.withAccountTransaction({ accountId, expectedVersion: 'any', actor: USER }, (tx) =>
        tx.getTrade(`trd_${other}`),
      ),
    ).toMatchObject({ status: 'committed', value: null });
  });

  it('maps a lock wait past the timeout to lock_timeout', async () => {
    const holder = await db.newPool(1).connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM paper_accounts WHERE id = $1 FOR UPDATE', [accountId]);
      const result = await txs.withAccountTransaction(
        { accountId, expectedVersion: 'any', actor: USER },
        async () => undefined,
      );
      expect(result).toEqual({ status: 'conflict', reason: 'lock_timeout' });
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
  });

  it('serializes same-account transactions and never folds from the same version', async () => {
    const slow = new PostgresPaperAccountTransactions(db.newPool(4));
    const aInside = deferred();
    const releaseA = deferred();
    const a = slow.withAccountTransaction({ accountId, expectedVersion: 'any', actor: USER }, async (tx) => {
      aInside.resolve();
      await releaseA.promise;
      await tx.insertOrder(order(accountId, `ord_a_${accountId}`));
      return tx.priorVersion;
    });
    await aInside.promise;
    let bPrior: string | null = null;
    const b = slow.withAccountTransaction({ accountId, expectedVersion: 'any', actor: USER }, async (tx) => {
      bPrior = tx.priorVersion;
      await tx.insertOrder(order(accountId, `ord_b_${accountId}`));
      return tx.priorVersion;
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(bPrior).toBeNull();
    releaseA.resolve();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toMatchObject({ status: 'committed', value: '0', stateVersion: '1' });
    expect(rb).toMatchObject({ status: 'committed', value: '1', stateVersion: '2' });
  });

  it('does not block a different account', async () => {
    const other = await freshAccount();
    const pool = new PostgresPaperAccountTransactions(db.newPool(4));
    const aInside = deferred();
    const releaseA = deferred();
    const a = pool.withAccountTransaction({ accountId, expectedVersion: 'any', actor: USER }, async (tx) => {
      aInside.resolve();
      await releaseA.promise;
      await tx.insertOrder(order(accountId, `ord_hold_${accountId}`));
    });
    await aInside.promise;
    const b = await pool.withAccountTransaction(
      { accountId: other, expectedVersion: 'any', actor: USER },
      async (tx) => {
        await tx.insertOrder(order(other, `ord_free_${other}`));
      },
    );
    expect(b).toMatchObject({ status: 'committed', stateVersion: '1' });
    releaseA.resolve();
    await a;
  });

  it('keeps versions as decimal strings beyond the double-precision range', async () => {
    await db.pool.query(`UPDATE paper_accounts SET state_version = 9007199254740993 WHERE id = $1`, [
      accountId,
    ]);
    const result = await txs.withAccountTransaction(
      { accountId, expectedVersion: '9007199254740993', actor: USER },
      async (tx) => {
        await tx.insertOrder(order(accountId, `ord_big_${accountId}`));
      },
    );
    expect(result).toMatchObject({ status: 'committed', stateVersion: '9007199254740994' });
  });
});
