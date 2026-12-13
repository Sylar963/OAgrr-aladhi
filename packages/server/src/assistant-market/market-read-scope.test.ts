import { expect, it, vi } from 'vitest';
import { AssistantMarketDataReader } from './market-data-reader.js';
import { MarketReadScope } from './market-read-scope.js';

it('shares only pending reads within a run and retries failures', async () => {
  const reader = new AssistantMarketDataReader();
  const inject = vi.fn(async () => ({ statusCode: 200, body: { underlyings: ['BTC'] } }));
  reader.bind(inject);
  const one = new MarketReadScope();
  const two = new MarketReadScope();
  const read = () => reader.listUnderlyings();
  await Promise.all([one.run(read), one.run(read), two.run(read)]);
  expect(inject).toHaveBeenCalledTimes(2);
  inject.mockRejectedValueOnce(new Error('offline'));
  expect((await one.run(read)).ok).toBe(false);
  expect((await one.run(read)).ok).toBe(true);
  expect(inject).toHaveBeenCalledTimes(4);
});
