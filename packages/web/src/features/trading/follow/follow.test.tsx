import type { PaperTradeFollowDto } from '@oggregator/protocol';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import FollowedToSettlement from './FollowedToSettlement';
import {
  linePath,
  niceTicks,
  pnlDomain,
  priceDomain,
  settlementRelation,
  timeTicks,
} from './follow-geometry';

const OPEN = Date.parse('2026-10-18T12:49:00Z');
const SETTLE = Date.parse('2026-10-20T08:00:00Z');
const TEN_MIN = 600_000;

// The block from the reference chart: short 81,500 put + 82,000 call, 12.5 each.
function settledFollow(): PaperTradeFollowDto {
  const points: PaperTradeFollowDto['points'] = [];
  const steps = Math.floor((SETTLE - OPEN) / TEN_MIN);
  for (let i = 0; i < steps; i++) {
    const ts = OPEN + i * TEN_MIN;
    const phase = i / steps;
    const underlyingUsd = phase < 0.18 ? 81_900 - 1_300 * (phase / 0.18) : 80_600 + 2_400 * Math.min(1, (phase - 0.18) / 0.3);
    const pnl = phase < 0.18 ? -4_745 * (phase / 0.18) : -4_745 + 18_700 * ((phase - 0.18) / 0.82);
    points.push({ ts, underlyingUsd, pnlMarkUsd: pnl, pnlCloseUsd: pnl - 300 });
  }
  points.push({ ts: SETTLE, underlyingUsd: 81_459.59, pnlMarkUsd: 13_954, pnlCloseUsd: 13_954 });
  return {
    tradeId: 'trd_block',
    underlying: 'BTC',
    label: 'Short strangle',
    strategyName: 'Short strangle',
    status: 'closed',
    openedAt: OPEN,
    expiryAt: SETTLE,
    sampleIntervalMs: TEN_MIN,
    legs: [
      { expiry: '2026-10-20', strike: 81_500, optionRight: 'put', entryQuantity: -12.5 },
      { expiry: '2026-10-20', strike: 82_000, optionRight: 'call', entryQuantity: -12.5 },
    ],
    entryPremiumUsd: 14_530,
    entryFeesUsd: 12,
    points,
    worst: { ts: OPEN + Math.floor(steps * 0.18) * TEN_MIN, pnlUsd: -4_745, underlyingUsd: 80_600 },
    settlement: { ts: SETTLE, priceUsd: 81_459.59, source: 'gateio', pnlUsd: 13_954, keptFraction: 13_954 / 14_530 },
  };
}

afterEach(cleanup);

describe('follow geometry', () => {
  it('picks round ticks and UTC-aligned time ticks', () => {
    expect(niceTicks([80_400, 83_200], 5)).toEqual([80_500, 81_000, 81_500, 82_000, 82_500, 83_000]);
    const ticks = timeTicks([OPEN, SETTLE], 8);
    expect(ticks.every((t) => new Date(t).getUTCHours() % 6 === 0 && new Date(t).getUTCMinutes() === 0)).toBe(true);
  });

  it('keeps strikes, settlement, zero, and premium inside the domains', () => {
    const follow = settledFollow();
    const [pLo, pHi] = priceDomain(follow);
    expect(pLo).toBeLessThan(80_600);
    expect(pHi).toBeGreaterThan(82_000);
    const [lo, hi] = pnlDomain(follow);
    expect(lo).toBeLessThan(-4_745);
    expect(hi).toBeGreaterThan(14_530);
  });

  it('breaks the line at missing samples instead of bridging the gap', () => {
    expect(linePath([{ x: 0, y: 1 }, { x: 1, y: null }, { x: 2, y: 3 }, { x: 3, y: 4 }])).toBe('M0.0,1.0M2.0,3.0L3.0,4.0');
  });

  it('describes where settlement landed against the strikes', () => {
    expect(settlementRelation(settledFollow())).toBe('$40 below the put');
    const inside = settledFollow();
    inside.settlement = { ...inside.settlement!, priceUsd: 81_700 };
    expect(settlementRelation(inside)).toBe('between the strikes');
  });
});

describe('FollowedToSettlement', () => {
  it('annotates premium, worst point, settlement, and the kept share like the reference chart', () => {
    render(<FollowedToSettlement follow={settledFollow()} />);
    expect(screen.getByText('premium received $14,530')).toBeTruthy();
    expect(screen.getByText('worst point, −$4,745')).toBeTruthy();
    expect(screen.getByText('BTC near 80,600')).toBeTruthy();
    expect(screen.getByText('settled 81,459.59')).toBeTruthy();
    expect(screen.getByText('$40 below the put')).toBeTruthy();
    expect(screen.getByText('kept $13,954, 96%')).toBeTruthy();
    expect(screen.getByText('81,500 put')).toBeTruthy();
    expect(screen.getByText('82,000 call')).toBeTruthy();
    expect(screen.getByText(/n = \d+ marks, 10 min apart/)).toBeTruthy();
  });

  it('shows the live result and the expiry marker while the trade is open', () => {
    const follow = settledFollow();
    const open: PaperTradeFollowDto = {
      ...follow,
      status: 'open',
      settlement: null,
      points: follow.points.slice(0, 120),
    };
    render(<FollowedToSettlement follow={open} />);
    expect(screen.getByText(/Followed to settlement · live/)).toBeTruthy();
    expect(screen.getByText('expiry')).toBeTruthy();
    expect(screen.getByText(/^now .*% of premium$/)).toBeTruthy();
  });

  it('explains when no mark has landed yet', () => {
    render(<FollowedToSettlement follow={{ ...settledFollow(), status: 'open', settlement: null, worst: null, points: [] }} />);
    expect(screen.getByText(/first mark lands on the next 10-minute boundary/)).toBeTruthy();
  });
});
