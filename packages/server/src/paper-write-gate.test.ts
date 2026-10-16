import { afterEach, describe, expect, it } from 'vitest';
import {
  assertPaperWritesAllowed,
  configurePaperWriteGate,
  PaperWriteGateConfigError,
  PaperWritesHaltedError,
  paperWriteGateHealth,
  paperWritesAllowed,
  resolvePaperWriteGate,
} from './paper-write-gate.js';

afterEach(() => {
  configurePaperWriteGate(resolvePaperWriteGate({}));
});

describe('resolvePaperWriteGate', () => {
  it('defaults a missing or blank mode to legacy', () => {
    expect(resolvePaperWriteGate({}).mode).toBe('legacy');
    expect(resolvePaperWriteGate({ PAPER_ATOMIC_WRITES_MODE: '  ' }).mode).toBe('legacy');
  });

  it('accepts halt with a config version', () => {
    const config = resolvePaperWriteGate({
      PAPER_ATOMIC_WRITES_MODE: 'halt',
      PAPER_ATOMIC_WRITES_CONFIG_VERSION: 'paper-gate-1',
    });
    expect(config.mode).toBe('halt');
    expect(config.configVersion).toBe('paper-gate-1');
  });

  it('fails closed on halt without a config version', () => {
    expect(() => resolvePaperWriteGate({ PAPER_ATOMIC_WRITES_MODE: 'halt' })).toThrow(
      PaperWriteGateConfigError,
    );
  });

  it.each(['allowlist', 'all', 'HALT', 'off'])('rejects %s on the preparatory artifact', (mode) => {
    expect(() =>
      resolvePaperWriteGate({
        PAPER_ATOMIC_WRITES_MODE: mode,
        PAPER_ATOMIC_WRITES_CONFIG_VERSION: 'v1',
      }),
    ).toThrow(PaperWriteGateConfigError);
  });

  it('parses the allowlist and drops empty entries', () => {
    const config = resolvePaperWriteGate({ PAPER_ATOMIC_WRITES_ALLOWLIST: ' acct_a, ,acct_b,' });
    expect([...config.allowlist]).toEqual(['acct_a', 'acct_b']);
  });
});

describe('gate decisions', () => {
  it('allows every write in legacy mode', () => {
    expect(paperWritesAllowed('acct_a')).toBe(true);
    expect(paperWritesAllowed()).toBe(true);
    expect(() => assertPaperWritesAllowed('acct_a')).not.toThrow();
  });

  it('rejects every write in halt mode', () => {
    configurePaperWriteGate(
      resolvePaperWriteGate({
        PAPER_ATOMIC_WRITES_MODE: 'halt',
        PAPER_ATOMIC_WRITES_CONFIG_VERSION: 'v1',
      }),
    );
    expect(paperWritesAllowed('acct_a')).toBe(false);
    expect(paperWritesAllowed()).toBe(false);
    expect(() => assertPaperWritesAllowed('acct_a')).toThrow(PaperWritesHaltedError);
  });

  it('reports health without account ids', () => {
    configurePaperWriteGate(
      resolvePaperWriteGate({
        PAPER_ATOMIC_WRITES_MODE: 'halt',
        PAPER_ATOMIC_WRITES_CONFIG_VERSION: 'v1',
        PAPER_ATOMIC_WRITES_ALLOWLIST: 'acct_secret',
      }),
    );
    const health = paperWriteGateHealth();
    expect(health).toEqual({ mode: 'halt', configVersion: 'v1', allowlistCount: 1 });
    expect(JSON.stringify(health)).not.toContain('acct_secret');
  });
});
