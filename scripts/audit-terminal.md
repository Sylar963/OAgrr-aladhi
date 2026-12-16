# BTC options terminal performance audit

15 December 2026 UTC · workspace ee519d85 · local production bundle index-D9IhZCS0.js

**Profile backend stalls first.** The server normally sends changes about twice per second. Both layouts occasionally went over two seconds between messages. Faster polling would add work to a process that already misses its timing targets.

## Correction and profiling follow-up, 16 December

The first-run welcome dialog covered the chain during the original tests. Treat the frame and DOM timings below as measurements with that overlay visible. The revised probe dismisses the dialog and reports `dismissedWelcome`. On the existing build, a 10-second desktop check after dismissal measured 16.7 ms median frame spacing and 33.3 ms median latest-message-to-row time (16 row changes). This corrects the baseline. It does not measure a deployed speedup.

With the dialog visible, disabling only backdrop filtering in Chromium yielded 235 frame callbacks in 4.5 seconds. Disabling only ordinary filters yielded 66 and disabling only shadows yielded 63. The welcome dialog was the only element with an active backdrop filter. Its CSS now uses a darker translucent overlay without blur.

A synthetic comparison of 80 strikes, nine venues and both sides changed all seven fractional fields per quote, including nested fees. A CPU profile identified redundant number formatting. Across two rounds of 60 iterations the original averaged 11–12 ms per batch and the revised comparator averaged 6–7 ms under profiling. Another 50,000 randomized pairs produced identical diffs. Typical sparse updates may save less time. This test cannot attribute production stalls to quote comparisons.

After deployment, compare `runtime.gc.maxMs`, `totalMs` and `count` in /api/health with the same five-minute event-loop window. GC durations include observed collection activity and do not establish main-thread pause duration. Use a representative CPU profile to investigate any remaining long gaps.

## Baseline

Headless Chromium on the server host opened the default BTC chain expiring 16 December, with nine venues selected. Each layout ran separately for 45 seconds after three updates. All nine feeds reported connected at the beginning and end. There were no observed sequence gaps or replacement snapshots in 173 updates. The layouts sampled different market activity.

| Measurement in ms | Desktop median / p95 / max | Touch layout median / p95 / max |
| --- | --- | --- |
| Time between updates | 501 / 694 / 2,125 | 505 / 846 / 2,771 |
| Server metadata timestamp to browser parse start | 40 / 167 / 913 | 48 / 342 / 654 |
| Browser JSON parsing | 1.3 / 2.6 / 3.9 | 1.3 / 1.9 / 2.2 |
| Animation frame interval | 66.7 / 83.4 / 183 | 16.7 / 33.4 / 133 |
| Local /api/ready round trip | 16 / 125 / 1,168 | 24 / 371 / 1,767 |

A blank page in the same browser averaged 60 frame callbacks per second at each size. The desktop terminal managed about 15. Headless rendering, available CPU and graphics acceleration can differ substantially from a workstation. Recheck on the actual device before setting a frame budget. No physical phone, WAN, order submission, execution or concurrent-user load was tested.

### Backend evidence

* From 20:25 to 21:25 UTC, before the probes, the service logged 120 consecutive 30-second event-loop warnings. Median window p99 was 119 ms. In 94 windows the maximum reached at least one second. The worst was 2,032 ms. The [monitor](../packages/core/src/utils/event-loop-lag.ts) samples at 10 ms resolution, so a raw p95 target below 10 ms would be misleading.
* A 25-second Linux thread sample showed 2.58 CPU cores in use by the backend, including 0.71 on the main thread. Twelve logical CPUs were available. RSS ranged from 4,043 to 4,069 MiB across twelve five-minute heartbeats. These observations cannot identify GC pauses or the functions consuming CPU.
* The [runtime](../packages/core/src/runtime/chain/chain-runtime.ts) coalesces changes by symbol and checks pending changes every 500 ms. A change just missing a tick can wait nearly 500 ms before processing, plus any scheduling delay. GEX has a separate two-second minimum interval. The [server](../packages/server/src/chain-stream-session.ts) already caches serialized bodies for subscribers.
* The [browser](../packages/web/src/hooks/useChainWs.ts) schedules desktop cache writes on the next animation frame. A [mobile layout](../packages/web/src/lib/breakpoints.ts) starts a 1,000 ms timer on the first pending update. Later changes can share that timer. A one-second wait therefore applies to the first queued change and can be much shorter for the last.

## Row timing follow-up

A separate 30-second run per layout used the mobile card selector and desktop row selector. It recorded 55 desktop and 54 mobile updates with no sequence gaps. The longest interval was 4.27 seconds on desktop and 2.64 seconds on mobile. This follow-up ran after a resource-intensive test suite. Its backend histogram still included the earlier load.

| Timing proxy in ms, median / p95 | Desktop (51 text changes) | Touch layout (22 text changes) |
| --- | --- | --- |
| First pending message to row change | 68 / 125 | 1,039 / 1,048 |
| Last pending message to row change | 67 / 104 | 362 / 587 |
| Newest venue timestamp in latest batch to row change | 329 / 672 | 696 / 870 |

The median number of messages per observed text change was one on desktop and two on mobile. The mobile wait matches the explicit timer. Each blank viewport recorded a median 16.7 ms frame interval. Desktop again rose to 66.7 ms with the terminal open. Chromium reported scripts occupying 5.6% of elapsed desktop time and layout 1.6%. A rendering trace is needed to distinguish the remaining work from headless graphics overhead.

## Reproduce

Use the running local web and API service on port 3100. Install the browser tooling in a temporary directory if needed. Run separately from builds and tests.

```bash
audit_dir=$(mktemp -d)
npm install --prefix "$audit_dir" playwright@1.49.1
"$audit_dir/node_modules/.bin/playwright" install chromium
PW="$audit_dir/node_modules/playwright/index.mjs" node scripts/audit-terminal.mjs 45 > "$audit_dir/results.json"
journalctl --user -u ogg-backend.service --since '1 hour ago' -g 'event loop lag' -o cat
```

The [probe](./audit-terminal.mjs) uses a fresh browser context per viewport and a local Node WebSocket relay because the live server restricts browser origins. The relay adds overhead. No server settings change. Readiness is sampled about once per second, so short stalls can be missed. Health histograms reset independently every five minutes. Percentiles use nearest ranks. Renderer task time includes overlapping subcategories.

The [metadata](../packages/core/src/runtime/chain/projection.ts) tracks the newest timestamp per venue. In the desktop sample median age at generation ranged from 187 ms to 993 ms. This depends on market activity and clock alignment. It cannot measure transport time alone. The probe pairs queued messages with the next observed strike-row text mutation. Unchanged visible rows, unrelated updates, and batched writes can skew these estimates. The newest quote in the batch can belong to a different strike. DOM mutation precedes paint. Exact exchange-to-pixel latency remains unmeasured.

## Recommended experiments

1. Capture a sampling CPU profile and GC timings on an isolated replay of peak traffic. Correlate stalls with projection, diff generation, serialization, scheduled jobs and GC. Compare p99 loop delay and gaps over one second against the same replay.
2. Trace the desktop renderer with and without animated widgets on the target workstation. Check scripting, layout, paint and frame intervals. Keep the chain subscription and viewport fixed.
3. After reducing stalls, compare 500 ms and 250 ms server intervals and 1,000 ms and 250 ms mobile timers independently. Track update age, CPU, payload bytes, sequence gaps and dropped frames. Keep the existing settings if tail latency or reliability worsens.
4. For exact attribution, carry sampled venue, contract and sequence identifiers through receipt, projection, send, cache commit and visible row render. Record server and browser clock offsets. Keep aggregate metrics separate from per-contract freshness.

## Second round deployment checks

The server selects a 250 ms WebSocket batch interval. Other core consumers keep the 500 ms default. The mobile browser starts a 250 ms timer on the first update in each batch. These waits can accumulate. Neither setting guarantees a maximum quote age.

1. Run `VITEST_MAX_WORKERS=4 pnpm precommit`. Build core before the server. Keep server and core artifacts from the same revision.
2. To check a candidate browser build without replacing live files, set `OGG_AUDIT_WEB_DIST` to its absolute output directory when running the probe. This substitutes only the HTML and assets. The local backend still supplies the data.
3. After the server rollout, check `/api/health` for GC metrics. Compare three 45-second runs with the same chain, viewport and similar activity. Check sequence breaks, new snapshots, p95 update gaps, slow clients, CPU and the five-minute event-loop histogram. A busy chain should approach four updates per second.
4. If gaps or CPU pressure worsen, set `CHAIN_PUSH_INTERVAL_MS=500` in the server environment and restart the service. Only 250 and 500 are accepted. To restore the old mobile timer, roll back the web bundle separately.
