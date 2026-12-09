import { setDefaultResultOrder } from 'node:dns';
import { runPaperAtomicPreflight } from './paper-atomic-preflight.js';

setDefaultResultOrder('ipv4first');

const { Pool } = await import('pg');
const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required to run the paper atomic preflight');
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  const report = await runPaperAtomicPreflight(pool);
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
} finally {
  await pool.end();
}
