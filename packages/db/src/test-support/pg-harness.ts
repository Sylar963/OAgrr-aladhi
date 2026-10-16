import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
type Pool = pg.Pool;

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../migrations');
const ROLLBACKS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../rollbacks');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres']);

export class TestDatabaseUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TestDatabaseUnavailableError';
  }
}

// Production DATABASE_URL (Neon) lives in the repo .env; never fall back to it.
export function requireTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): URL {
  const raw = env['TEST_DATABASE_URL'];
  if (!raw) {
    throw new TestDatabaseUnavailableError(
      'TEST_DATABASE_URL is required for real-Postgres tests; an unavailable database fails the run',
    );
  }
  const url = new URL(raw);
  if (!LOCAL_HOSTS.has(url.hostname) && env['TEST_DATABASE_ALLOW_REMOTE'] !== '1') {
    throw new TestDatabaseUnavailableError(
      `TEST_DATABASE_URL host ${url.hostname} is not local; set TEST_DATABASE_ALLOW_REMOTE=1 for a disposable remote server`,
    );
  }
  return url;
}

export async function listMigrations(): Promise<string[]> {
  return (await readdir(MIGRATIONS_DIR)).filter((entry) => entry.endsWith('.sql')).sort();
}

export async function applyMigrationFile(pool: Pool, entry: string): Promise<void> {
  const sql = await readFile(join(MIGRATIONS_DIR, entry), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [entry]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function applyRollbackFile(pool: Pool, entry: string): Promise<void> {
  const sql = await readFile(join(ROLLBACKS_DIR, entry), 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('DELETE FROM schema_migrations WHERE version = $1', [entry]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export interface IsolatedDatabase {
  readonly name: string;
  readonly url: string;
  readonly pool: Pool;
  newPool(max?: number): Pool;
  applyMigrations(options?: { before?: string }): Promise<void>;
  drop(): Promise<void>;
}

export async function createIsolatedDatabase(
  options: { migrate?: boolean | { before: string }; poolMax?: number } = {},
): Promise<IsolatedDatabase> {
  const base = requireTestDatabaseUrl();
  const name = `ogg_t_${process.pid}_${randomBytes(4).toString('hex')}`;
  const admin = new Pool({ connectionString: base.toString(), max: 1 });
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } catch (error) {
    await admin.end();
    throw new TestDatabaseUnavailableError(`could not create test database: ${String(error)}`);
  }

  const dbUrl = new URL(base.toString());
  dbUrl.pathname = `/${name}`;
  const url = dbUrl.toString();
  const pools: Pool[] = [];
  const newPool = (max = 10): Pool => {
    const pool = new Pool({ connectionString: url, max });
    // Idle clients are terminated by DROP ... WITH (FORCE) and by crash tests;
    // an unhandled pool 'error' event would abort the worker.
    pool.on('error', () => {});
    pools.push(pool);
    return pool;
  };
  const pool = newPool(options.poolMax ?? 16);

  const applyMigrations = async (opts: { before?: string } = {}): Promise<void> => {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version TEXT PRIMARY KEY,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
    );
    const applied = new Set(
      (await pool.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map(
        (row) => row.version,
      ),
    );
    for (const entry of await listMigrations()) {
      if (opts.before !== undefined && entry >= opts.before) break;
      if (applied.has(entry)) continue;
      await applyMigrationFile(pool, entry);
    }
  };

  const drop = async (): Promise<void> => {
    await Promise.allSettled(pools.map((p) => p.end()));
    try {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  };

  if (options.migrate !== false) {
    const before = typeof options.migrate === 'object' ? options.migrate.before : undefined;
    await applyMigrations(before !== undefined ? { before } : {});
  }

  return { name, url, pool, newPool, applyMigrations, drop };
}
