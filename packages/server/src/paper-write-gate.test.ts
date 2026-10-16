import { afterEach, describe, expect, it } from 'vitest';
import {
  assertPaperWritesAllowed,
  configurePaperWriteGate,
  NO_PERSISTENCE_GATE,
  PaperWriteGateConfigError,
  PaperWritesHaltedError,
  paperWriteGateHealth,
  paperWritesAllowed,
  resolvePaperWriteGate,
  resolveStartupPaperWriteGate,
} from './paper-write-gate.js';

const V = { PAPER_ATOMIC_WRITES_CONFIG_VERSION: 'paper-atomic-v1' };

afterEach(() => {
  configurePaperWriteGate(NO_PERSISTENCE_GATE);
});

describe('resolvePaperWriteGate (atomic artifact)', () => {
  it.each([undefined, '', 'legacy', 'LEGACY', 'off'])('fails startup for mode %s', (mode) => {
    expect(() =>
      resolvePaperWriteGate({ ...V, ...(mode !== undefined ? { PAPER_ATOMIC_WRITES_MODE: mode } : {}) }),
    ).toThrow(PaperWriteGateConfigError);
  });

  it('requires a config version in every mode', () => {
    expect(() => resolvePaperWriteGate({ PAPER_ATOMIC_WRITES_MODE: 'all' })).toThrow(/CONFIG_VERSION/);
  });

  it('requires a non-empty allowlist in allowlist mode', () => {
    expect(() =>
      resolvePaperWriteGate({ ...V, PAPER_ATOMIC_WRITES_MODE: 'allowlist', PAPER_ATOMIC_WRITES_ALLOWLIST: ' , ' }),
    ).toThrow(/ALLOWLIST/);
  });

  it('stays halted without persistence instead of demanding configuration', () => {
    expect(resolveStartupPaperWriteGate({})).toBe(NO_PERSISTENCE_GATE);
    expect(() => resolveStartupPaperWriteGate({ DATABASE_URL: 'postgres://x' })).toThrow(
      PaperWriteGateConfigError,
    );
  });
});

describe('gate decisions', () => {
  it('halt rejects every write', () => {
    configurePaperWriteGate(resolvePaperWriteGate({ ...V, PAPER_ATOMIC_WRITES_MODE: 'halt' }));
    expect(paperWritesAllowed('acct_a')).toBe(false);
    expect(paperWritesAllowed()).toBe(false);
    expect(() => assertPaperWritesAllowed('acct_a')).toThrow(PaperWritesHaltedError);
  });

  it('allowlist admits only listed accounts and no cross-account writer', () => {
    configurePaperWriteGate(
      resolvePaperWriteGate({
        ...V,
        PAPER_ATOMIC_WRITES_MODE: 'allowlist',
        PAPER_ATOMIC_WRITES_ALLOWLIST: 'acct_a, acct_b',
      }),
    );
    expect(paperWritesAllowed('acct_a')).toBe(true);
    expect(paperWritesAllowed('acct_c')).toBe(false);
    expect(paperWritesAllowed()).toBe(false);
  });

  it('all admits every write', () => {
    configurePaperWriteGate(resolvePaperWriteGate({ ...V, PAPER_ATOMIC_WRITES_MODE: 'all' }));
    expect(paperWritesAllowed('acct_z')).toBe(true);
    expect(paperWritesAllowed()).toBe(true);
  });

  it('reports health without account ids', () => {
    configurePaperWriteGate(
      resolvePaperWriteGate({
        ...V,
        PAPER_ATOMIC_WRITES_MODE: 'allowlist',
        PAPER_ATOMIC_WRITES_ALLOWLIST: 'acct_secret',
      }),
    );
    const health = paperWriteGateHealth();
    expect(health).toEqual({ mode: 'allowlist', configVersion: 'paper-atomic-v1', allowlistCount: 1 });
    expect(JSON.stringify(health)).not.toContain('acct_secret');
  });
});
