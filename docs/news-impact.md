# News alerts and market impact

## Rollout

1. Apply `packages/db/migrations/0047_news_impact.sql` through the main migration pipeline during the scheduled Neon maintenance window. The table stores one JSONB payload per event. Later batches update the same ID as additional windows close.
2. Deploy the rebuilt protocol, core, DB, server and web packages. Use a single recorder per local cache path. Keep the directory containing `NEWS_CACHE_PATH` on persistent storage. The recorder writes a sibling file with suffix `.impact`.
3. Configure the existing news feed. Confirm `NEWS_DB_FLUSH_INTERVAL_MS=86400000` and leave `NEWS_DB_FLUSH_ON_DISPOSE` disabled. The default news schedule inherits the market data interval. The Impact endpoint reads local state and never queries Neon.
4. Open News → Impact and check current quote coverage. The recorder needs fresh prices before detection. Allow 30 minutes for the longest pre-event window. Initial feed backfill is skipped.
5. On the next scheduled batch, verify that news_impact receives rows. Failed batches remain pending locally across restarts. The local comparison window retains about 90 days. Protect this cache because it is not automatically restored from Neon.

## Reading the dashboard

- Under News → Alerts, toggle critical and watch independently. Desktop delivery requires permission and a running dashboard. Audio playback depends on browser activation. Alerts follow ingestion, which defaults to polling every 15 seconds.
- A gray flag opens a tracked event. Teal means at least one instrument moved 0.50% or more in either direction at the latest sampled horizon. Severity colors stay independent.
- Impact lists the latest 200 tracked events. Red, yellow and quantum-related headlines qualify after repeat filtering. The recorder requests a shared Bybit linear snapshot roughly every second. Coverage measures returned prices, not trade freshness. Thin instruments and closed sessions can show unchanged last trades.
- Returns use the last snapshot up to three seconds before detection as baseline. Post-event samples use the first available snapshot at or after each target, under three seconds late (under one second late for the one-second window). Missing windows stay blank. The excess column subtracts the median across all available instruments, including when a sector filter is active.
- Historical columns summarize earlier same-topic 15-minute observations available before detection. Topic matching uses rules and existing relevance tags. Overlapping stories, missed duplicates, publication lag and broad market moves can confound results. No forecast or order is generated.
