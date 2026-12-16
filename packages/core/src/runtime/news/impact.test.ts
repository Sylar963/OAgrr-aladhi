import { describe, expect, it } from 'vitest';
import type { ImpactEvent } from '@oggregator/protocol';
import { sampleImpact, impactHistory, impactTopic } from './impact.js';

function story(detected: number): ImpactEvent {
  return {
    id: String(detected),
    detected,
    published: 0,
    topic: 'Exchange incident',
    text: '',
    samples: {},
    times: {},
  };
}
describe('market reaction measurements', () => {
  it('uses the baseline for post returns and the earlier price for pre returns', () => {
    const e = story(60000);
    sampleImpact(e, { at: 60000, prices: { BTC: 100 } }, 0);
    sampleImpact(e, { at: 0, prices: { BTC: 80 } }, -60);
    sampleImpact(e, { at: 65000, prices: { BTC: 75, ETH: 40 } }, 5);
    expect(e.samples[-60]).toEqual({ BTC: 25 });
    expect(e.samples[5]).toEqual({ BTC: -25 });
  });
  it('excludes future, incomplete and unrelated events', () => {
    const e = story(1);
    e.samples = { 5: { BTC: 0.12 }, 60: { BTC: -0.6 }, 900: { BTC: -1 } };
    e.times = { 900: 900001 };
    expect(impactHistory([e], story(900000))).toEqual({});
    expect(impactHistory([e, story(2), { ...e, topic: 'Other' }], story(900002))).toEqual({
      BTC: { count: 1, median: -1, negative: 1, delay: 60 },
    });
  });
  it('distinguishes security contexts', () => {
    expect(impactTopic('Justice Department hacked', [])).toBe('Government breach');
    expect(impactTopic('Quantum attacks on BTC', [])).toBe('Quantum · crypto');
  });
});
