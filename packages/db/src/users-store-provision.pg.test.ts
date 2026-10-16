import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIsolatedDatabase, type IsolatedDatabase } from './test-support/pg-harness.js';
import { PostgresUsersStore } from './users-store.js';

let db: IsolatedDatabase;
let users: PostgresUsersStore;

beforeAll(async () => {
  db = await createIsolatedDatabase();
  users = new PostgresUsersStore(db.newPool(8));
});

afterAll(async () => {
  await db.drop();
});

describe('first sign-in provisioning', () => {
  it('creates one version-zero account whose init cash references an auth-attributed activity', async () => {
    const input = {
      clerkUserId: 'clerk_1',
      email: 'a@b.c',
      displayName: 'Ann',
      accountId: 'acct_prov_1',
      accountLabel: "Ann's Account",
      initialCashUsd: 100_000,
      createdAt: new Date('2026-10-16T00:00:00Z'),
    };
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        users.provisionByClerkId({ ...input, accountId: `acct_prov_${i + 1}` }),
      ),
    );
    const accountIds = new Set(results.map((row) => row?.defaultAccountId));
    expect(accountIds.size).toBe(1);
    const accountId = [...accountIds][0]!;
    const user = results[0]!;

    const chain = await db.pool.query(
      `SELECT a.state_version::text AS version, c.account_state_version::text AS cash_version,
              c.actor_kind, c.actor_id, act.kind, act.actor_id AS activity_actor
       FROM paper_accounts a
       JOIN paper_cash_ledger c ON c.account_id = a.id AND c.reason = 'init'
       JOIN paper_trade_activity act ON act.id::text = c.ref_id
       WHERE a.id = $1`,
      [accountId],
    );
    expect(chain.rows).toEqual([
      {
        version: '0',
        cash_version: '0',
        actor_kind: 'auth',
        actor_id: user.id,
        kind: 'account_initialized',
        activity_actor: user.id,
      },
    ]);
    const orphanAccounts = await db.pool.query(
      `SELECT COUNT(*)::int AS n FROM paper_accounts WHERE id LIKE 'acct_prov_%'`,
    );
    expect(orphanAccounts.rows[0].n).toBe(1);
  });
});
