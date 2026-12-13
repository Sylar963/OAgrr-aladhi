import { expect, it } from 'vitest';
import { PostgresPortfolioAssistantStore } from './portfolio-assistant-store.js';
import { createIsolatedDatabase } from './test-support/pg-harness.js';

it('paginates tied timestamps without losing messages or exposing another user’s thread', async () => {
  const db = await createIsolatedDatabase();
  try {
    const store = new PostgresPortfolioAssistantStore(db.pool);
    const threadId = crypto.randomUUID();
    await db.pool.query(
      "INSERT INTO paper_accounts (id,label,initial_cash_usd) VALUES ('acct','test',100)",
    );
    await db.pool.query("INSERT INTO users (id,clerk_user_id) VALUES ('owner','test')");
    await store.createPortfolioAssistantThread({
      id: threadId,
      userId: 'owner',
      accountId: 'acct',
      source: 'manual',
      underlying: null,
      title: 'test',
      createdAt: new Date(0),
    });
    await db.pool.query(
      `INSERT INTO portfolio_assistant_messages
      (id,thread_id,role,content,status,created_at)
      SELECT gen_random_uuid(), $1, 'user', i::text, 'complete', to_timestamp(1)
      FROM generate_series(1,51) i`,
      [threadId],
    );
    const input = { threadId, userId: 'owner', limit: 50 };
    const recent = await store.listPortfolioAssistantMessages(input);
    const cursor = `1000:${recent[0]!.id}`;
    const earlier = await store.listPortfolioAssistantMessages({ ...input, cursor });
    expect(earlier).toHaveLength(1);
    expect(new Set([...recent, ...earlier].map((row) => row.id)).size).toBe(51);
    expect(await store.listPortfolioAssistantMessages({ ...input, cursor: '1000' })).toEqual([]);
    expect(
      await store.listPortfolioAssistantMessages({ ...input, cursor, userId: 'other' }),
    ).toEqual([]);
  } finally {
    await db.drop();
  }
});
