# BTC Exposure

This read-only workspace uses the existing BTC chain adapters, the server's in-memory dealer book and the same BTC trade buffer as Flow. The live view runs independently of the recorder, migrations and Neon. Replay reads local recordings only.

Live defaults to all venues. Select one venue to inspect its contribution. The surface refreshes every four seconds and the forming candle follows the existing BTC spot feed. Dealer book estimates follow the existing dealer tick. The route and recorder share a short-lived snapshot cache by venue scope and expiry. Neither starts a trade subscription.

## Internal rollout

1. Set `BTC_EXPOSURE_LIVE=1` in the server environment at the next planned deployment. The API remains unregistered by default.
2. Build the dashboard with `VITE_BTC_EXPOSURE_LIVE=1 pnpm --filter @oggregator/web build`. Open Market → BTC Exposure or `#exposure`. Keep both flags off outside the intended deployment. Flags control availability, not access rights.
3. Check `GET /api/exposure-surface?expiry=nearest&model=flow&venues=all`. Compare the displayed time, selected expiry, included contracts, stale quotes, book coverage and fallback count. Verify the nearest selection rolls at settlement. A pinned date stays pinned. Return to Nearest if the pinned date expires.
4. To roll back, remove the two flags and redeploy. Keep the independent recorder configuration unchanged. Avoid ad hoc backend restarts because other services can hydrate from Neon.

## Reading the display

The left hour shows one-minute BTC candles over recorded five-minute exposures. It expands as expiry approaches. The divider marks the frame timestamp. Only the right side is projected. Each chart has a separate absolute maximum for the visible price window and uses square-root intensity. Gamma uses red for negative and green for positive. Charm uses cyan for negative and amber for positive. Optional white lines track sign changes. Gamma peaks are green and troughs yellow. Charm peaks are gold and troughs cyan. Curves join mutually nearest levels of the same kind less than 1.5 price rows apart in adjacent five-minute samples. Extrema use a three-point quadratic fit for display. Missing or unresolved columns break the curves. The node search refines the grid up to fourfold when necessary.

Move over a projection or focus the grid and use arrow keys to inspect a cell. Zoom and pan adjust the visible price range on both panels. They leave the underlying grid spacing unchanged. The center histogram reports BTC-equivalent position by strike. The projected readout uses scenario price, which can differ from a listed strike.

Flow mode infers positions and uses conventional signs for uncovered legs. When no eligible position matches, signed flow exposure is unavailable. Conventional mode assumes long calls and short puts. Gross OI shows unsigned concentration only. Hedge demand is a hypothetical instantaneous rate at fixed IV and fixed relative forward basis.

## Replay

1. Configure one writer with `BTC_EXPOSURE_RECORD=1` and a persistent `BTC_EXPOSURE_DIR` on a filesystem that supports hard links. The default is `.cache/btc-exposure` relative to the server. Keep the whole directory across restarts, including `last-attempt`. Readers need access to the same directory.
2. The first daily upload applies the idempotent table definition from migration 0048 if the relation is missing. The normal migration runner can still track its version. The existing volatility heatmap flush must be enabled for uploads. Collection continues locally if uploads are unavailable. The recorder samples only the nearest unexpired BTC expiry across venues every five minutes. It records completed one-minute aggregate BTC candles alongside the contract frame.
3. Replay preserves the recorded venue scope. Legacy frames remain Deribit-only. Choose Replay and select a recorded expiry. The slider indexes actual observations, with the original UTC timestamp displayed. Play requests the next frame during the current one and targets 600 ms per step at 1×. Playback waits for a slow response and preserves every observation. It stops before intervals longer than 7½ minutes. Next crosses the gap manually. Return to live resumes polling.
4. The left hour shows recorded inputs repriced on the selected frame's absolute price axis. Blank intervals have no corresponding observation or lie outside the recorded grid. The right side projects from the selected observation. Color limits lock to the starting frame during playback. Stronger values saturate. Pausing rescales the display.
5. The timeline endpoint is `GET /api/exposure-surface/timeline`. Request a replay with `GET /api/exposure-surface?expiry=YYYY-MM-DD&model=flow&at=UTC_MILLISECONDS`. A cursor before the first observation, five minutes or more beyond the previous one, or at settlement returns 404. Replay uses the recorded book and never fills missing positions from the live service. Requests combining a cursor with a single-venue filter are rejected.

## Retention and recovery

The replay directory links to compressed files in the local upload queue. Daily upload removes the queue name after SQL succeeds. The replay name remains available for seven days. The next capture prunes older links. The queue is capped at 2,016 files and each compressed frame at 512 KiB. If it fills, new captures stop and log errors. Investigate pending uploads before clearing files. Damaged gzip files stay in the queue for inspection while healthy slots continue uploading.

Back up the entire directory preserving hard links. To verify a restore, point a separate reader with recording disabled at a restored copy and compare timeline entries and replay responses. The server never hydrates replay from Neon. Existing uploaded data requires a separate restore procedure outside the interactive path. The upload hook runs inside the existing market data sync with a persisted 24-hour minimum between attempts, including failed attempts.


## Supporting panels

Choose two instruments to compare mark IV in percent. The chart uses the past hour of local five-minute recordings plus the selected snapshot. Only the nearest expiry is recorded, so later expiries may show a current value without history. Missing marks leave gaps.

The blue channel uses spot ± spot × ATM IV × √(years remaining to expiry). Each completed candle uses the most recent recorded marks known by its close, with a maximum age of 7½ minutes. The latest range extends horizontally across the projected area and shades the strike histogram. The taker chart shows twelve rolling five-minute buckets from the buffered screen tape. It matches the venue and native instrument, skips blocks and identified combination trades, and counts trades using snapshot IV or spot in place of missing trade inputs. The delta estimate is in BTC. Older recordings without trade summaries show unavailable.

## Internal validation

From the repository root, run the local report with the recorder's directory. It defaults to `.cache/btc-exposure` and respects `BTC_EXPOSURE_DIR`.

```bash
packages/server/node_modules/.bin/tsx packages/server/src/scripts/exposure-report.ts > /tmp/exposure-report.json
jq '{frames, unreadable, alerts, results}' /tmp/exposure-report.json
journalctl --user -u ogg-backend.service -g 'BTC exposure diagnostics' -o cat -n 10
```

The report reads only the seven-day local archive. It recomputes all metrics using the current build. Save the JSON and the commit ID before changing parameters, then compare both builds on a copy of the same archive. The recorder also logs aggregate diagnostics after each five-minute capture. It holds a bounded rolling history in memory, so a restart resets live comparisons until enough samples arrive. No extra DB calls, subscriptions or public routes are involved.

1. Check unreadable records and alerts first. Conventional Gamma and Charm and gross Gamma are compared against central differences of delta, normalized by the sum of absolute leg sensitivities. Errors above 0.1% trigger an investigation. This is a numerical tolerance, separate from model quality. Alerts also cover inventory exceeding open interest and absolute net Gamma exceeding gross. Null values indicate insufficient inputs.
2. Review each expiry and venue set independently. Check missing Flow frames, mean Flow attribution and the fallback and estimated trade counts in logs. Changing contract coverage can change exposure even when the venue list stays the same.
3. For observations 4–6 minutes apart, compare mean absolute errors of repricing the previous book at the later observed spot and time with carrying the previous value forward unchanged. Gamma is USD per 1% and Charm is BTC per hour. This measures sensitivity to changing inputs. Both estimates use the same model, and the later spot is known only after the interval.
4. The hourly diagnostic compares the realized spot move with the earlier ATM IV scaled to the elapsed time, allowing one minute of timestamp jitter. It uses overlapping observations. It tests a one-hour horizon separately from the chart's expiry band. Check multiple expiries and hold out later dates before tuning. These diagnostics cannot establish actual dealer positions or profitability.

Endpoint labels show the last visible sample of each curve. G+ and C+ identify local peaks, G− and C− identify local troughs. Hover over the curve or tap or focus the label for UTC time and approximate signed exposure at the nearest price row. A trough can have positive exposure.

The default 1% prominence filter retains a curve if at least one sample stands out by 1% of the maximum absolute exposure in that time slice. Prominence uses the smaller drop on either side of a peak before encountering a higher value or the grid edge. Troughs invert this calculation. Select All nodes to see weaker curves. This display filter leaves the heatmap, zero crossings and calculations unchanged.
