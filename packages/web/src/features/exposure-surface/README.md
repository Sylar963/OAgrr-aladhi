# BTC Exposure

This read-only workspace uses the existing BTC chain adapters, the server's in-memory dealer book and the same BTC trade buffer as Flow. The live view runs independently of the recorder, migrations and Neon. Replay reads local recordings only.

Live defaults to all venues. Select one venue to inspect its contribution. The surface refreshes every four seconds and the forming candle follows the existing BTC spot feed. Dealer book estimates follow the existing dealer tick. The route and recorder share a short-lived snapshot cache by venue scope and expiry. Neither starts a trade subscription.

## Internal rollout

1. Set `BTC_EXPOSURE_LIVE=1` in the server environment at the next planned deployment. The API remains unregistered by default.
2. Build the dashboard with `VITE_BTC_EXPOSURE_LIVE=1 pnpm --filter @oggregator/web build`. Open Market → BTC Exposure or `#exposure`. Keep both flags off outside the intended deployment. Flags control availability, not access rights.
3. Check `GET /api/exposure-surface?expiry=nearest&model=flow&venues=all`. Compare the displayed time, selected expiry, included contracts, stale quotes, book coverage and fallback count. Verify the nearest selection rolls at settlement. A pinned date stays pinned. Return to Nearest if the pinned date expires.
4. To roll back, remove the two flags and redeploy. Keep the independent recorder configuration unchanged. Avoid ad hoc backend restarts because other services can hydrate from Neon.

## Reading the display

The left 30% shows one-minute BTC spot candles from the shared spot feed. The divider marks the frame timestamp. Only the right side is projected. Each chart has a separate absolute maximum for the visible price window and uses square-root intensity. Gamma uses red for negative and green for positive. Charm uses cyan for negative and amber for positive. White lines track sign changes. Gold tracks local peaks, green tracks Gamma troughs and cyan tracks Charm troughs. Curves join mutually nearest levels of the same kind less than 1.5 price rows apart in adjacent five-minute samples. Extrema use a three-point quadratic fit for display. Missing or unresolved columns break the curves. The dashed implied range is separate.

Move over a projection or focus the grid and use arrow keys to inspect a cell. Zoom and pan adjust the visible price range on both panels. They leave the underlying grid spacing unchanged. The center histogram reports BTC-equivalent position by strike. The projected readout uses scenario price, which can differ from a listed strike.

Flow mode infers positions and uses conventional signs for uncovered legs. When no eligible position matches, signed flow exposure is unavailable. Conventional mode assumes long calls and short puts. Gross OI shows unsigned concentration only. Hedge demand is a hypothetical instantaneous rate at fixed IV and fixed relative forward basis.

## Replay

1. Configure one writer with `BTC_EXPOSURE_RECORD=1` and a persistent `BTC_EXPOSURE_DIR` on a filesystem that supports hard links. The default is `.cache/btc-exposure` relative to the server. Keep the whole directory across restarts, including `last-attempt`. Readers need access to the same directory.
2. The first daily upload applies the idempotent table definition from migration 0048 if the relation is missing. The normal migration runner can still track its version. The existing volatility heatmap flush must be enabled for uploads. Collection continues locally if uploads are unavailable. The recorder samples only the nearest unexpired BTC expiry across venues every five minutes. It records completed one-minute aggregate BTC candles alongside the contract frame.
3. Replay preserves the recorded venue scope. Legacy frames remain Deribit-only. Choose Replay and select a recorded expiry. The slider indexes actual observations, with the original UTC timestamp displayed. Play advances one recorded frame every 1.5 seconds at 1×. It stops before intervals longer than 7½ minutes. Next crosses the gap manually. Return to live resumes polling.
4. The left hour shows recorded inputs repriced on the selected frame's absolute price axis. Blank intervals have no corresponding observation or lie outside the recorded grid. The right side projects from the selected observation. Color limits lock to the starting frame during playback. Stronger values saturate. Pausing rescales the display.
5. The timeline endpoint is `GET /api/exposure-surface/timeline`. Request a replay with `GET /api/exposure-surface?expiry=YYYY-MM-DD&model=flow&at=UTC_MILLISECONDS`. A cursor before the first observation, five minutes or more beyond the previous one, or at settlement returns 404. Replay uses the recorded book and never fills missing positions from the live service.

## Retention and recovery

The replay directory links to compressed files in the local upload queue. Daily upload removes the queue name after SQL succeeds. The replay name remains available for seven days. The next capture prunes older links. The queue is capped at 2,016 files and each compressed frame at 512 KiB. If it fills, new captures stop and log errors. Investigate pending uploads before clearing files. Damaged gzip files stay in the queue for inspection while healthy slots continue uploading.

Back up the entire directory preserving hard links. To verify a restore, point a separate reader with recording disabled at a restored copy and compare timeline entries and replay responses. The server never hydrates replay from Neon. Existing uploaded data requires a separate restore procedure outside the interactive path. The upload hook runs inside the existing market data sync with a persisted 24-hour minimum between attempts, including failed attempts.


## Supporting panels

Choose two instruments to compare mark IV in percent. The chart uses the past hour of local five-minute recordings plus the selected snapshot. Only the nearest expiry is recorded, so later expiries may show a current value without history. Missing marks leave gaps.

The dashed projection spans one modeled standard deviation using spot × ATM IV × √(elapsed years). The range summary uses the last projected timestamp. The taker chart shows twelve rolling five-minute buckets from the buffered screen tape. It matches the venue and native instrument, skips blocks and identified combination trades, and counts trades using snapshot IV or spot in place of missing trade inputs. The delta estimate is in BTC. Older recordings without trade summaries show unavailable.
