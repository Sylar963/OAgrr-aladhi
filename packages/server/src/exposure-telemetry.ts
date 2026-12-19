import { cdf, computeExposureSurface, d1, exposurePanels } from '@oggregator/core';
import type { ExposureFrame } from '@oggregator/protocol';

const hour = 3600000;
const year = 365 * 24 * hour;

// Independent central differences of delta, normalized by absolute leg contributions
// so offsets between calls and puts don't turn small dollar errors into large ratios.
function reference(frame: ExposureFrame) {
  let gamma = 0,
    charm = 0,
    grossGamma = 0,
    grossCharm = 0;
  for (const c of frame.contracts) {
    const { forward, spot, markIv, contractSize, oi, quoteTs } = c;
    const remaining = c.expiryTs - frame.observedAt;
    if (
      !forward ||
      !spot ||
      !markIv ||
      !contractSize ||
      !oi ||
      !quoteTs ||
      remaining <= 0 ||
      quoteTs > frame.observedAt ||
      frame.observedAt - quoteTs > 60000
    )
      continue;
    const size = oi * contractSize * (c.right === 'call' ? 1 : -1);
    const delta = (f: number, ms: number) => cdf(d1(f, c.strike, markIv, ms / year));
    const bump = forward * Math.min(1e-5, markIv * Math.sqrt(remaining / year) * 0.001);
    const dt = remaining * 0.001;
    const g =
      (size *
        spot *
        spot *
        0.01 *
        (delta(forward + bump, remaining) - delta(forward - bump, remaining))) /
      (2 * bump);
    const t =
      (size * hour * (delta(forward, remaining - dt) - delta(forward, remaining + dt))) / (2 * dt);
    gamma += g;
    charm += t;
    grossGamma += Math.abs(g);
    grossCharm += Math.abs(t);
  }
  return { gamma, charm, grossGamma, grossCharm };
}

function measure(frame: ExposureFrame) {
  const options = { moves: [0], times: [frame.observedAt] };
  const flow = computeExposureSurface(frame, options);
  const conventional = computeExposureSurface(frame, { ...options, model: 'conventional' });
  const gross = computeExposureSurface(frame, { ...options, model: 'gross' });
  const col = flow.columns[0]!;
  const cell = col.cells[0];
  const base = conventional.columns[0]!.cells[0];
  const grossGamma = gross.columns[0]!.cells[0]?.gexUsdPerPct ?? null;
  const ref = reference(frame);
  const checks = {
    gammaError:
      base && ref.grossGamma > 0 ? Math.abs(base.gexUsdPerPct - ref.gamma) / ref.grossGamma : null,
    charmError:
      base?.charmBtcPerHour != null && ref.grossCharm > 0
        ? Math.abs(base.charmBtcPerHour - ref.charm) / ref.grossCharm
        : null,
    grossError:
      grossGamma != null && ref.grossGamma > 0
        ? Math.abs(grossGamma - ref.grossGamma) / ref.grossGamma
        : null,
  };
  const issues: string[] = [];
  for (const [key, value] of Object.entries(checks))
    if (value !== null && (!Number.isFinite(value) || value > 0.001)) issues.push(key);
  if (cell && grossGamma != null && Math.abs(cell.gexUsdPerPct) > grossGamma * 1.000001 + 1e-6)
    issues.push('netExceedsGross');
  if (
    frame.contracts.some(
      (c) =>
        c.book &&
        (Math.abs(c.book.dealerContracts) > c.book.lastOi + 1e-6 ||
          c.book.flowContracts > c.book.lastOi + 1e-6),
    )
  )
    issues.push('inventoryExceedsOi');
  const spot = flow.referenceSpot;
  const atmIv = exposurePanels(frame, spot, []).atmIv;
  const venues =
    frame.coverage
      ?.filter((c) => c.status === 'included')
      .map((c) => c.venue)
      .sort()
      .join(',') ?? frame.venue;
  return {
    version: 1,
    observedAt: frame.observedAt,
    expiry: frame.expiry,
    venues,
    spot,
    atmIv,
    flowGamma: cell?.gexUsdPerPct ?? null,
    flowCharm: cell?.charmBtcPerHour ?? null,
    conventionalGamma: base?.gexUsdPerPct ?? null,
    grossGamma,
    flowShare: cell?.flowShare ?? null,
    fallbackContracts: col.fallbackContracts,
    activeContracts: col.activeContracts,
    estimatedTrades: frame.flow?.estimated ?? null,
    usedTrades: frame.flow?.used ?? null,
    ...checks,
    issues,
  };
}

type Metrics = ReturnType<typeof measure>;

export class ExposureTelemetry {
  private recent: Metrics[] = [];
  private previous: ExposureFrame | undefined;
  observe(frame: ExposureFrame) {
    const current = measure(frame);
    const previous = this.recent.at(-1);
    const sameScope = (m: Metrics) => m.expiry === current.expiry && m.venues === current.venues;
    const elapsed = previous ? current.observedAt - previous.observedAt : 0;
    const spot = current.spot;
    let drift = null;
    if (
      this.previous &&
      previous?.spot &&
      spot &&
      sameScope(previous) &&
      elapsed >= 240000 &&
      elapsed <= 360000 &&
      previous.flowGamma != null &&
      current.flowGamma != null &&
      current.flowCharm != null &&
      previous.flowCharm != null
    ) {
      const projection = computeExposureSurface(this.previous, {
        moves: [spot / previous.spot - 1],
        times: [current.observedAt],
      }).columns[0]!.cells[0];
      if (projection?.charmBtcPerHour != null)
        drift = {
          gammaAbsError: Math.abs(projection.gexUsdPerPct - current.flowGamma),
          gammaUnchangedError: Math.abs(previous.flowGamma - current.flowGamma),
          charmAbsError: Math.abs(projection.charmBtcPerHour - current.flowCharm),
          charmUnchangedError: Math.abs(previous.flowCharm - current.flowCharm),
        };
    }
    const earlier = this.recent.find(
      (m) => sameScope(m) && Math.abs(current.observedAt - m.observedAt - hour) <= 60000,
    );
    const hourMoveSigma =
      spot && earlier?.spot && earlier.atmIv
        ? (spot / earlier.spot - 1) /
          (earlier.atmIv * Math.sqrt((current.observedAt - earlier.observedAt) / year))
        : null;
    this.previous = frame;
    this.recent = [...this.recent, current].slice(-15);
    return { ...current, drift, hourMoveSigma };
  }
}
