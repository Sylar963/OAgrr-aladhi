import { useMeasuredWidth } from '@features/surface/use-measured-width';
import type { PaperTradeFollowDto } from '@oggregator/protocol';
import { useId } from 'react';
import styles from './FollowedToSettlement.module.css';
import {
  type Domain,
  fmtPrice,
  fmtSignedUsd,
  fmtTimeTick,
  linePath,
  niceTicks,
  pnlDomain,
  pnlValue,
  priceDomain,
  scale,
  settlementRelation,
  timeDomain,
  timeTicks,
} from './follow-geometry';

const MARGIN = { top: 26, right: 72, bottom: 26, left: 64 };
const PRICE_HEIGHT = 250;
const PNL_HEIGHT = 250;

interface Props {
  follow: PaperTradeFollowDto;
}

function legsSentence(follow: PaperTradeFollowDto): string {
  const parts = follow.legs.map((leg) => {
    const day = new Date(`${leg.expiry}T00:00:00Z`).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
    const side = leg.entryQuantity < 0 ? 'short' : 'long';
    return `${side} ${Math.abs(leg.entryQuantity)} ${day} ${fmtPrice(leg.strike)} ${leg.optionRight}`;
  });
  return `${follow.underlying} ${parts.join(' + ')}`;
}

export default function FollowedToSettlement({ follow }: Props) {
  const [ref, width] = useMeasuredWidth<HTMLDivElement>(720);
  const clipId = useId();
  const innerW = Math.max(120, width - MARGIN.left - MARGIN.right);
  const xDomain = timeDomain(follow);
  const x = scale(xDomain, [MARGIN.left, MARGIN.left + innerW]);
  const xTicks = timeTicks(xDomain, Math.max(2, Math.floor(innerW / 130)));
  const credit = follow.entryPremiumUsd > 0;

  if (follow.points.length < 2) {
    return (
      <div className={styles.root} ref={ref}>
        <Header follow={follow} />
        <div className={styles.empty}>
          Tracking started. The first mark lands on the next 10-minute boundary.
        </div>
      </div>
    );
  }

  const priceY = scale(priceDomain(follow), [PRICE_HEIGHT - MARGIN.bottom, MARGIN.top]);
  const priceTicks = niceTicks(priceDomain(follow), 5);
  const strikes = [...new Set(follow.legs.map((leg) => leg.strike))].sort((a, b) => a - b);
  const strikeLabel = (strike: number) =>
    `${fmtPrice(strike)} ${follow.legs
      .filter((leg) => leg.strike === strike)
      .map((leg) => leg.optionRight)
      .join('/')}`;

  const pnlDom: Domain = pnlDomain(follow);
  const pnlY = scale(pnlDom, [PNL_HEIGHT - MARGIN.bottom, MARGIN.top]);
  const pnlTicks = niceTicks(pnlDom, 5);
  const zeroY = pnlY(0);
  const markPath = linePath(follow.points.map((p) => ({ x: x(p.ts), y: p.pnlMarkUsd == null ? null : pnlY(p.pnlMarkUsd) })));
  const closePath = linePath(follow.points.map((p) => ({ x: x(p.ts), y: p.pnlCloseUsd == null ? null : pnlY(p.pnlCloseUsd) })));
  const defined = follow.points.filter((p) => pnlValue(p) != null);
  const areaPath =
    defined.length > 1
      ? `M${x(defined[0]!.ts).toFixed(1)},${zeroY.toFixed(1)}` +
        defined.map((p) => `L${x(p.ts).toFixed(1)},${pnlY(pnlValue(p)!).toFixed(1)}`).join('') +
        `L${x(defined.at(-1)!.ts).toFixed(1)},${zeroY.toFixed(1)}Z`
      : '';
  const last = defined.at(-1);
  const lastPnl = last ? pnlValue(last) : null;
  const worst = follow.worst != null && follow.worst.pnlUsd < 0 ? follow.worst : null;
  // Two label lines need ~36px; flip above the point when the drawdown sits near the axis.
  const worstLabelY =
    worst == null
      ? 0
      : pnlY(worst.pnlUsd) + 38 > PNL_HEIGHT - MARGIN.bottom
        ? pnlY(worst.pnlUsd) - 30
        : pnlY(worst.pnlUsd) + 16;
  const relation = settlementRelation(follow);
  const expiryX = follow.status === 'open' && follow.expiryAt != null ? x(follow.expiryAt) : null;

  const summary = follow.settlement
    ? `Settled at ${fmtPrice(follow.settlement.priceUsd)}; final result ${fmtSignedUsd(follow.settlement.pnlUsd)}.`
    : `Open; current result ${lastPnl == null ? 'unknown' : fmtSignedUsd(lastPnl)}.`;

  return (
    <div className={styles.root} ref={ref}>
      <Header follow={follow} />

      <svg className={styles.chart} width={width} height={PRICE_HEIGHT} role="img" aria-label={`${follow.underlying} price against the strikes. ${summary}`}>
        {priceTicks.map((tick) => (
          <g key={tick}>
            <line className={styles.grid} x1={MARGIN.left} x2={MARGIN.left + innerW} y1={priceY(tick)} y2={priceY(tick)} />
            <text className={styles.axisLabel} x={MARGIN.left - 8} y={priceY(tick)} textAnchor="end" dominantBaseline="middle">
              {fmtPrice(tick)}
            </text>
          </g>
        ))}
        {strikes.length > 1 && (
          <rect
            className={styles.band}
            x={MARGIN.left}
            width={innerW}
            y={priceY(strikes.at(-1)!)}
            height={priceY(strikes[0]!) - priceY(strikes.at(-1)!)}
          />
        )}
        {strikes.map((strike, i) => (
          <g key={strike}>
            <line className={styles.strike} x1={MARGIN.left} x2={MARGIN.left + innerW} y1={priceY(strike)} y2={priceY(strike)} />
            <text
              className={styles.strikeLabel}
              x={MARGIN.left + 8}
              y={priceY(strike) + (i === strikes.length - 1 ? -6 : 14)}
            >
              {strikeLabel(strike)}
            </text>
          </g>
        ))}
        {expiryX != null && (
          <g>
            <line className={styles.expiry} x1={expiryX} x2={expiryX} y1={MARGIN.top} y2={PRICE_HEIGHT - MARGIN.bottom} />
            <text className={styles.axisLabel} x={expiryX - 4} y={MARGIN.top - 8} textAnchor="end">
              expiry
            </text>
          </g>
        )}
        <path
          className={styles.underlying}
          d={linePath(follow.points.map((p) => ({ x: x(p.ts), y: p.underlyingUsd == null ? null : priceY(p.underlyingUsd) })))}
        />
        {follow.settlement && (
          <g>
            <circle className={styles.settleDot} cx={x(follow.settlement.ts)} cy={priceY(follow.settlement.priceUsd)} r={5} />
            <text className={styles.settleLabel} x={x(follow.settlement.ts) - 10} y={priceY(follow.settlement.priceUsd) + 22} textAnchor="end">
              settled {fmtPrice(follow.settlement.priceUsd)}
            </text>
            {relation && (
              <text className={styles.settleLabel} x={x(follow.settlement.ts) - 10} y={priceY(follow.settlement.priceUsd) + 38} textAnchor="end">
                {relation}
              </text>
            )}
          </g>
        )}
      </svg>

      <svg className={styles.chart} width={width} height={PNL_HEIGHT} role="img" aria-label={`Trade result over time. ${summary}`}>
        <defs>
          <clipPath id={`${clipId}-below`}>
            <rect x={MARGIN.left} width={innerW} y={zeroY} height={Math.max(0, PNL_HEIGHT - MARGIN.bottom - zeroY)} />
          </clipPath>
        </defs>
        {pnlTicks.map((tick) => (
          <g key={tick}>
            <line className={styles.grid} x1={MARGIN.left} x2={MARGIN.left + innerW} y1={pnlY(tick)} y2={pnlY(tick)} />
            <text className={styles.axisLabel} x={MARGIN.left - 8} y={pnlY(tick)} textAnchor="end" dominantBaseline="middle">
              {fmtSignedUsd(tick)}
            </text>
          </g>
        ))}
        {xTicks.map((tick) => (
          <text key={tick} className={styles.axisLabel} x={x(tick)} y={PNL_HEIGHT - 6} textAnchor="middle">
            {fmtTimeTick(tick)}
          </text>
        ))}
        <line className={styles.zero} x1={MARGIN.left} x2={MARGIN.left + innerW} y1={zeroY} y2={zeroY} />
        {credit && (
          <g>
            <line className={styles.premium} x1={MARGIN.left} x2={MARGIN.left + innerW} y1={pnlY(follow.entryPremiumUsd)} y2={pnlY(follow.entryPremiumUsd)} />
            <text className={styles.axisLabel} x={MARGIN.left + 8} y={pnlY(follow.entryPremiumUsd) + 15}>
              premium received {fmtSignedUsd(follow.entryPremiumUsd)}
            </text>
          </g>
        )}
        {areaPath && <path className={styles.drawdown} d={areaPath} clipPath={`url(#${clipId}-below)`} />}
        {closePath && <path className={styles.closeLine} d={closePath} />}
        {markPath && <path className={styles.pnlLine} d={markPath} />}
        {worst && (
          <g>
            <circle className={styles.worstDot} cx={x(worst.ts)} cy={pnlY(worst.pnlUsd)} r={3.5} />
            <text className={styles.worstLabel} x={x(worst.ts) + 8} y={worstLabelY}>
              worst point, {fmtSignedUsd(worst.pnlUsd)}
            </text>
            {worst.underlyingUsd != null && (
              <text className={styles.worstLabel} x={x(worst.ts) + 8} y={worstLabelY + 16}>
                {follow.underlying} near {fmtPrice(Math.round(worst.underlyingUsd))}
              </text>
            )}
          </g>
        )}
        {last && lastPnl != null && (
          <g>
            <circle className={styles.endDot} cx={x(last.ts)} cy={pnlY(lastPnl)} r={5} />
            <text className={styles.endLabel} x={x(last.ts) - 10} y={pnlY(lastPnl) - 12} textAnchor="end">
              {follow.settlement
                ? follow.settlement.keptFraction != null
                  ? `kept ${fmtSignedUsd(follow.settlement.pnlUsd)}, ${Math.round(follow.settlement.keptFraction * 100)}%`
                  : `settled ${fmtSignedUsd(follow.settlement.pnlUsd)}`
                : `now ${fmtSignedUsd(lastPnl)}${credit ? `, ${Math.round((lastPnl / follow.entryPremiumUsd) * 100)}% of premium` : ''}`}
            </text>
          </g>
        )}
      </svg>

      <div className={styles.footer}>
        <span>n = {follow.points.length} marks, {Math.round(follow.sampleIntervalMs / 60_000)} min apart</span>
        <span aria-hidden="true">·</span>
        <span>premium at paper fill prices, fees {fmtSignedUsd(follow.entryFeesUsd)}</span>
        <span aria-hidden="true">·</span>
        <span className={styles.legend}>
          <i className={styles.legendMark} /> at marks <i className={styles.legendClose} /> closed at the touch, with fees
        </span>
      </div>
    </div>
  );
}

function Header({ follow }: Props) {
  return (
    <div className={styles.header}>
      <div className={styles.title}>
        Followed to settlement{follow.status === 'open' ? ' · live' : ''}
      </div>
      <div className={styles.subtitle}>
        {legsSentence(follow)}, opened {new Date(follow.openedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC.
        Top: {follow.underlying} spot against the strikes. Bottom: the trade result, marked every{' '}
        {Math.round(follow.sampleIntervalMs / 60_000)} min.
      </div>
    </div>
  );
}
