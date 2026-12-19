import { ExposureArchive } from '@oggregator/db';
import { ExposureTelemetry } from '../exposure-telemetry.js';

const archive = new ExposureArchive(process.env['BTC_EXPOSURE_DIR'] ?? '.cache/btc-exposure');
const monitor = new ExposureTelemetry();
const rows: ReturnType<ExposureTelemetry['observe']>[] = [];
const unreadable = [];
for (const { observedAt, expiry } of await archive.timeline()) {
  const frame = await archive.readAt(observedAt, expiry).catch(() => null);
  if (!frame) {
    unreadable.push(observedAt);
    continue;
  }
  rows.push(monitor.observe(frame));
}
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const groups = [...new Set(rows.map((r) => r.expiry + '/' + r.venues))];
const results = groups.map((scope) => {
  const sample = rows.filter((r) => r.expiry + '/' + r.venues === scope);
  const drift = sample.flatMap((r) => (r.drift ? [r.drift] : []));
  const moves = sample.flatMap((r) => (r.hourMoveSigma == null ? [] : [r.hourMoveSigma]));
  return {
    scope,
    frames: sample.length,
    flowUnavailable: sample.filter((r) => r.flowGamma === null).length,
    meanFlowShare: mean(sample.flatMap((r) => (r.flowShare == null ? [] : [r.flowShare]))),
    fiveMinutePairs: drift.length,
    gammaMAE: mean(drift.map((d) => d.gammaAbsError)),
    gammaUnchangedMAE: mean(drift.map((d) => d.gammaUnchangedError)),
    charmMAE: mean(drift.map((d) => d.charmAbsError)),
    charmUnchangedMAE: mean(drift.map((d) => d.charmUnchangedError)),
    hourlyPairs: moves.length,
    insideOneSigma: mean(moves.map((m) => Number(Math.abs(m) <= 1))),
  };
});
console.log(
  JSON.stringify(
    {
      version: 1,
      frames: rows.length,
      unreadable,
      alerts: rows.filter((r) => r.issues.length),
      results,
    },
    null,
    2,
  ),
);
