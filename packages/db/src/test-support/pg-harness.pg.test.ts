import { afterAll, describe, expect, it } from 'vitest';
import {
  createIsolatedDatabase,
  type IsolatedDatabase,
  listMigrations,
  requireTestDatabaseUrl,
  TestDatabaseUnavailableError,
} from './pg-harness.js';

describe('requireTestDatabaseUrl', () => {
  it('fails instead of skipping when unset', () => {
    expect(() => requireTestDatabaseUrl({})).toThrow(TestDatabaseUnavailableError);
  });

  it('refuses remote hosts unless explicitly allowed', () => {
    const env = { TEST_DATABASE_URL: 'postgres://u:p@ep-x.neon.tech/db' };
    expect(() => requireTestDatabaseUrl(env)).toThrow(/not local/);
    expect(
      requireTestDatabaseUrl({ ...env, TEST_DATABASE_ALLOW_REMOTE: '1' }).hostname,
    ).toBe('ep-x.neon.tech');
  });
});

describe('createIsolatedDatabase', () => {
  const dbs: IsolatedDatabase[] = [];

  afterAll(async () => {
    await Promise.all(dbs.map((db) => db.drop()));
  });

  it('applies every migration into a fresh database', async () => {
    const db = await createIsolatedDatabase();
    dbs.push(db);
    const applied = await db.pool.query<{ version: string }>(
      'SELECT version FROM schema_migrations ORDER BY version',
    );
    expect(applied.rows.map((row) => row.version)).toEqual(await listMigrations());
  });

  it('isolates databases from one another', async () => {
    const [a, b] = await Promise.all([createIsolatedDatabase(), createIsolatedDatabase()]);
    dbs.push(a, b);
    await a.pool.query(
      `INSERT INTO paper_accounts (id, label, initial_cash_usd, created_at) VALUES ('iso', 'x', 1, now())`,
    );
    const seen = await b.pool.query(`SELECT id FROM paper_accounts WHERE id = 'iso'`);
    expect(seen.rowCount).toBe(0);
  });

  it('can stop before a migration to model a prior schema', async () => {
    const all = await listMigrations();
    const last = all[all.length - 1]!;
    const db = await createIsolatedDatabase({ migrate: { before: last } });
    dbs.push(db);
    const applied = await db.pool.query('SELECT version FROM schema_migrations');
    expect(applied.rowCount).toBe(all.length - 1);
  });

  it('drops its database in teardown', async () => {
    const db = await createIsolatedDatabase({ migrate: false });
    await db.drop();
    const admin = await createIsolatedDatabase({ migrate: false });
    dbs.push(admin);
    const exists = await admin.pool.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      db.name,
    ]);
    expect(exists.rowCount).toBe(0);
  });
});
