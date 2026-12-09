import { instrumentKey } from '../book/pnl.js';

export interface SettlementInstrument {
  underlying: string;
  expiry: string;
  strike: number;
  optionRight: 'call' | 'put';
}

export interface SettlementPositionLike extends SettlementInstrument {
  netQuantity: number;
}

export interface TradeSettlementPositionLike extends SettlementPositionLike {
  tradeId: string;
}

export type SettlementCandidate =
  | { kind: 'trade'; tradeId: string; instrument: SettlementInstrument }
  | { kind: 'residual'; instrument: SettlementInstrument };

const QUANTITY_EPSILON = 1e-12;

export function isExpired(expiry: string, asOf: Date): boolean {
  return new Date(`${expiry}T08:00:00.000Z`).getTime() <= asOf.getTime();
}

// Open trade legs settle per trade even when other trades offset them in the
// account projection; any account quantity no trade owns settles separately.
export function settlementCandidates(
  accountPositions: SettlementPositionLike[],
  openTradePositions: TradeSettlementPositionLike[],
  asOf: Date,
): SettlementCandidate[] {
  const candidates: SettlementCandidate[] = [];
  const tradeNet = new Map<string, number>();
  const tradeLegs = [...openTradePositions]
    .filter((row) => Math.abs(row.netQuantity) > QUANTITY_EPSILON && isExpired(row.expiry, asOf))
    .sort((a, b) =>
      a.tradeId !== b.tradeId
        ? a.tradeId < b.tradeId
          ? -1
          : 1
        : instrumentKey(a) < instrumentKey(b)
          ? -1
          : 1,
    );
  for (const row of tradeLegs) {
    const key = instrumentKey(row);
    tradeNet.set(key, (tradeNet.get(key) ?? 0) + row.netQuantity);
    candidates.push({ kind: 'trade', tradeId: row.tradeId, instrument: pickInstrument(row) });
  }
  for (const pos of [...accountPositions].sort((a, b) =>
    instrumentKey(a) < instrumentKey(b) ? -1 : 1,
  )) {
    if (!isExpired(pos.expiry, asOf)) continue;
    const residual = pos.netQuantity - (tradeNet.get(instrumentKey(pos)) ?? 0);
    if (Math.abs(residual) > QUANTITY_EPSILON) {
      candidates.push({ kind: 'residual', instrument: pickInstrument(pos) });
    }
  }
  return candidates;
}

export function residualQuantity(
  accountNet: number,
  openTradeRows: SettlementPositionLike[],
): number {
  const allocated = openTradeRows.reduce((sum, row) => sum + row.netQuantity, 0);
  const residual = accountNet - allocated;
  return Math.abs(residual) > QUANTITY_EPSILON ? residual : 0;
}

function pickInstrument(row: SettlementInstrument): SettlementInstrument {
  return {
    underlying: row.underlying,
    expiry: row.expiry,
    strike: row.strike,
    optionRight: row.optionRight,
  };
}
