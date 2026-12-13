# Hermes intelligence and performance execution plan

In progress 2026-12-13 · Release checkpoint

**Outcome** — Hermes understands the selected instrument, follows a conversation across turns, explains changes using time-aligned platform evidence and answers routine questions without repeatedly scanning the ledger. Preserve existing chat clients, Alpha controls, read-only MCP boundaries and account isolation.

## Release scope

The first changes cover parts of PRs 01–08. The [operator notes and benchmark results](./HERMES.md#request-timings-and-exchange-history) document request timing, batched ledger writes, opt-in daily summaries and the rejected asset index. Scoped in-flight reads, stable pagination, compatible review lookup, narrow English and Spanish follow-ups, held-position focus, capability discovery, combined market snapshots, top-of-book comparisons and sampled flow summaries are implemented. The selected leg is validated against the current book and retained in saved evidence.

Migration 0046 and its rollback were rehearsed on an isolated PostgreSQL 17 restore. All 54 account, date and instrument-underlying groups reconciled across 219 fills. Use `packages/db/scripts/verify-exchange-trade-daily.sql` after backfill in a stable snapshot to check for dirty days and mismatches.

Further work includes selection outside Portfolio, durable multi-turn constraints, additional tools, scheduled snapshots, driver attribution, hybrid retrieval, expanded model evaluation and scale decisions. Investigate concurrent latency under sustained traffic before expanding to larger ledgers.

## Delivery order

Each row is a separately reviewable change. Effort is a planning estimate in engineering days for one engineer, including tests. Re-estimate after the baseline. Independent rows can proceed once their dependencies pass.

| PR | Deliverable | Owner | Depends on | Days |
|---|---|---|---|---:|
| 01 | Trace and benchmark the current request | Server + QA | — | 2–3 |
| 02 | Remove repeated reads and deduplicate requests | Server | 01 | 2–3 |
| 03 | Benchmark and deploy justified indexes | DB | 01 | 1–3 |
| 04 | Incremental ledger summaries and reconciliation | DB | 01 | 4–7 |
| 05 | Conversation state and progressive context | Server + protocol | 02 | 4–6 |
| 06 | Dashboard selection and follow-ups | Web + protocol | 05 | 3–5 |
| 07 | Data catalog, quality contracts and runtime reuse | Core + server | 01 | 3–5 |
| 08 | Market, liquidity and event tools | Core + server | 07 | 5–8 |
| 09 | Versioned portfolio snapshots | DB + core | 04, 07 | 3–5 |
| 10 | Change analysis and P&L attribution | Core + server | 05, 08, 09 | 5–8 |
| 11 | Preference memory and hybrid library retrieval | Server | 05, 07 | 3–5 |
| 12 | Expanded eval suite and staged release | QA + operations | Start at 01, finish after 02–11 | 3–5 |
| 13 | Shared cache and model experiments | Infrastructure + ML | 12 | 2–4 for feasibility only |

Core delivery through PR 12 totals **38–63 engineering days**. This excludes production observation time, model training and optional infrastructure deployment. First checkpoint after PRs 01–03 is a measured before/after report with query counts, plans and response timings. First user-visible checkpoint after PR 06 is a bilingual multi-turn dashboard demo.

## 01 · Establish a baseline

- [ ] Instrument `packages/server/src/portfolio-assistant-conversation-service.ts`, context builder, gateway, run registry and MCP handler. Reuse existing first-token, usage and tool timings. Correlate by opaque run ID across concurrent chats.
- [ ] Measure entitlement, allowance, ownership, memory, history, pool wait, SQL execution, runtime computation, prefetch, prompt assembly, gateway first token, stream completion and checkpoint writes. Measure elapsed wall time separately from overlapping spans.
- [ ] Log bounded Pino fields for stage, outcome, duration, rows, payload size, token counts, cache result and tool. Exclude prompt text, portfolio values, credentials, raw account identifiers and portfolio references.
- [ ] Seed disposable PostgreSQL with 10k, 100k and 1M synthetic fills, multiple accounts, uneven underlying distributions, long threads and duplicate timestamps. Include null fees, unsynced accounts and late corrections. Run filtered and all-asset queries with cold and warm caches, 1 and 10 concurrent sessions, at least 100 measured requests per warm case.
- [ ] Record git revision, machine, PostgreSQL version, pool settings, fixture seed, model, prompt version, query counts, p50/p95, error rate, token cost per successful answer and query plans. Save sanitized results alongside the existing assistant eval baseline. Use a stub gateway for backend timing and a separate model run for end-to-end timing.

**Exit** — Reproduce the baseline twice. Identify the largest contributors to preparation and first-token latency. The October 10/14 result is historical only.

## 02 · Shorten the request path

- [x] In `portfolio-assistant-conversation-service.ts`, keep entitlement, quota and user/account ownership checks at the request boundary. Extract an internal history reader for an already authorized thread. Keep the user-scoped SQL join and all checks for independent history requests.
- [x] Load recent history and user memory concurrently after authorization and before planning. Preserve cancellation, idempotency, thread deletion behavior and progress events. Verify no second entitlement or ownership lookup on normal sends.
- [x] In `packages/db/src/portfolio-assistant-store.ts`, use a stable cursor containing both creation time and ID to match the existing sort and index. Accept legacy timestamp cursors. Test page boundaries with equal timestamps.
- [ ] Coalesce identical in-flight market reads within a run. Include dataset, normalized parameters, source and snapshot version in keys. Evict errors and discard the map at run end. Keep private reads scoped to the authorized user, account, network and venue.
- [ ] Benchmark the existing five-second streaming checkpoints. If they stall the stream, serialize and coalesce pending writes, flush before completion and prevent late writes overwriting final status.

**Exit** — Unchanged entitlement and quota behavior, no missing or duplicated messages, one fetch per identical in-flight request, lower SQL count and no p95 regression.

## 03 · Tune PostgreSQL with measured plans

- [ ] Capture `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` for the actual read queries in `exchange-portfolio-ledger-store.ts` and `portfolio-assistant-store.ts` on seeded data. Compare optional predicates with separate parameterized query shapes for a selected underlying and all assets. Preserve thread null semantics.
- [ ] Evaluate these candidate B-tree indexes individually.

| Table | Candidate columns | Workload |
|---|---|---|
| exchange_portfolio_trades | account_id, venue, underlying, traded_at DESC, trade_id DESC | Latest fills for one asset |
| exchange_portfolio_trades | account_id, venue, traded_at DESC, trade_id DESC | All assets, only if existing prefix needs expensive sorting |
| portfolio_assistant_threads | user_id, source, underlying, updated_at DESC | Recent threads in one scope |

- [ ] Compare buffers, sorts, rows filtered, p95, index bytes and ingestion throughput. Keep the existing message index. Avoid redundant indexes. Accept an index only with material read gains and acceptable write cost. Initial decision threshold is 20% lower target p95 with under 5% ingestion regression.
- [ ] Check the migration runner's transaction handling. Use ordinary DDL where lock time is acceptable. For large live tables, use a separately tracked concurrent build outside the transaction, verify index validity and document cleanup and rollback. Rehearse on a copy first.

**Exit** — Attach a keep/drop decision and measured evidence for each candidate, including valid no-change decisions.

## 04 · Replace repeated full-ledger aggregation

- [ ] Add additive migrations and rollbacks under `packages/db`. Key daily summaries by existing ledger account identity, venue, underlying and UTC trade date. Store count, gross buy/sell premium, fee and realized P&L sums, known and missing counts, first/last fill times and a source revision. Preserve sync coverage separately. Maintain mainnet-only ledger boundaries.
- [ ] In the ledger sync transaction, capture old and new buckets around trade upserts. Serialize per account and venue, recompute affected buckets from canonical rows, clear empty buckets and advance the revision atomically. Handle corrected dates, changed underlying, retries and concurrent workers. Skip unchanged rows.
- [ ] Backfill in bounded, restartable batches with a durable cursor. Recheck revisions to avoid overwriting newer writes. Serve raw reads until complete. Sum daily rows for selected and all assets. Add a lifetime row only if daily aggregation still misses the target.
- [ ] Shadow existing `loadTradeSummary()` against the new reader on a sample at the same revision. Preserve unsynced, empty, zero and unknown values. Verify truncation and audit coverage. Reconcile nightly and after backfills, alert on mismatch and fall back to raw reads for affected scopes.
- [ ] Test retries, corrections, all-null fees, mixed missing P&L, time boundaries, interrupted backfill, concurrent sync and rollback with real PostgreSQL.

**Exit** — Exact counts, timestamps and null states, matching monetary totals at displayed precision with documented floating-point tolerance, zero unexplained discrepancies, measured read and sync cost. Disable summary reads independently of writes.

## 05–06 · Conversation and active dashboard

- [ ] Extend `packages/protocol/src/portfolio-assistant.ts` with optional, bounded Zod view context. Support chain, portfolio, surface, GEX, Alpha, flow, news and scenario selections. Send stable identifiers, filters and view timestamp. Resolve positions and market values on the server. Reject unknown, unauthorized or mismatched references.
- [ ] Persist versioned thread state for intent, underlying, expiry, instruments, scenario, horizon, budget, provenance, validity and prior snapshot. Scope by user, account, thread, source and network. Update on successful turns using a revision check. Expire volatile selections, reset on scope changes and cascade deletion.
- [ ] Resolve explicit current instructions first, then compatible current selection, recent confirmed thread facts and durable preferences. Ask for clarification when references conflict materially. Never carry hypothetical inputs into live accounting. Resolve relative dates using an explicit time zone and as-of time.
- [ ] Extend `portfolio-assistant-context-policy.ts`, builder, evidence and prompt builder. Plan from resolved state and recent messages. Keep existing intent rules as fallback. Load only relevant sections, retain timestamps and limitations during compaction, and allow bounded follow-up retrieval. Avoid portfolio bootstrap for pure definitions when no account data is needed.
- [ ] In `packages/web/src/features/portfolio/assistant/`, pass selection through hooks and API. Add a visible removable context indicator with English and Spanish labels. Wire each view through its existing selection model. Preserve Alpha controls and legacy requests with no selection.

| Example | Minimum context | Expected behavior |
|---|---|---|
| What is delta? | Definition | No ledger or chain scan |
| What is my net delta? | Current scoped metrics | No historical fills |
| Why is this one expensive? | Selected contract, comparable quotes, quality | Identify contract or clarify |
| ¿Y mañana si baja otro 5%? | Prior scenario, horizon, current book | Preserve reference and distinguish cumulative vs new shock |
| What changed since my last review? | Two comparable snapshots and ledger changes | Disclose incomplete coverage |

**Exit** — Demonstrate all eight views, old clients, stale selections, account switching, duplicate sends, conflicting references and bilingual follow-ups. No cross-thread leakage.

## 07–08 · Connect the platform datasets

- [ ] Inventory the live tool registry against [HERMES.md](./HERMES.md) and [TechnicalBot.md](../../docs/TechnicalBot.md). Extend existing equivalent tools before adding names. Generate catalog entries from the registry with purpose, allowed scope, units, coverage, limits, timestamps, quality rules and failure modes.
- [ ] Define shared output envelopes for source, observed and retrieved times, clock skew, coverage, freshness, snapshot ID, limitations and evidence type. Label observed, calculated, estimated, inferred and unavailable values. Preserve item timestamps. Report partial coverage when observations cannot be aligned.
- [ ] In `packages/server/src/assistant-market/market-data-reader.ts`, benchmark shared typed readers against existing API calls. Keep reusable analytics in core, authorization and validation at the server boundary, and HTTP adapters for remote consumers. Compare API and direct-reader results on identical snapshots.
- [ ] Implement the following read-only capabilities in small batches with Zod inputs, bounded windows, cancellation, structured errors, output budgets, discovery tests and per-tool timing. Update the MCP documentation and synthetic eval handler with each batch.

| Batch | Proposed capability | Acceptance evidence |
|---|---|---|
| A | get_platform_capabilities, get_data_quality, get_market_snapshot | Discover actual listings and coverage, report stale quotes and timestamp skew |
| B | get_liquidity_analysis, compare_venues | Match contract economics, normalize quantities and premiums, identify insufficient depth and unknown fees |
| C | get_iv_percentile, get_flow_summary | Disclose window, sample count, missing intervals and comparable maturity/strike method. Deduplicate prints |
| D | get_event_timeline | Separate publication, arrival and revision times. Preserve source links, treat text as untrusted and avoid causal claims |
| E | get_portfolio_changes, get_pnl_attribution | Deliver with PR 10 through a scoped portfolio reference |

- [ ] Start with request-level reuse. Benchmark bounded process caches for public data only. Trial listing TTL 5 minutes, expiries 30–60 seconds, overview and chains 1–3 seconds, surface and flow 5–15 seconds, historical IV 1–5 minutes. Invalidate news on revisions and library data on index version. Never renew observation time on a cache hit. Refresh price-sensitive quotes and margin previews.
- [ ] Cap concurrent tool calls, prevent retry storms and expose missing data when a dependency times out. Test a stale venue, missing depth, mismatched contract, malicious headline and disconnected feed.

**Exit** — Each reported figure is traceable to an observation or calculation. No new order operations, arbitrary queries or unscoped private reads. Record payload and latency changes for each batch.

## 09–10 · Historical changes and attribution

- [ ] Read the local options knowledge file at `docs/knowledge/options-trading.md` before risk or opportunity work. Preserve reviewed assumptions and the Alpha workspace. Keep this work read-only. Any simulator changes follow the separate simulator controls and changelog.
- [ ] Capture compact snapshots on completed reviews and at scheduled UTC boundaries for enabled portfolios with available data. Include scoped identity, positions, quantities, marks, spot, IV as fractions, Greeks, equity, ledger revision, coverage, source times and model version. Deduplicate retries. Measure bytes per snapshot and project storage before enabling scheduled capture. Define retention and account deletion handling.
- [ ] Compare compatible snapshots only. Separate deposits, withdrawals, fills, fees, funding, realized and unrealized changes. Prevent double counting cash movements already included in equity. Show reconciliation to observed equity change before estimating drivers.
- [ ] Reprice matched positions using controlled spot, time and volatility changes. Document ordering and interaction effects. Keep estimated contributions separate from ledger facts. Always expose residuals, missing inputs and coverage. If snapshots are missing, give a partial answer with the earliest available comparison.
- [ ] Test flat markets, IV-only moves, new and closed positions, partial closes, expirations, transfers, different currencies, missing fees and incompatible model versions. Confirm a synthetic equity bridge balances at display precision.

**Exit** — Reproduce a previous-review explanation from stored evidence, with no fabricated history or unexplained balancing adjustment. Disable attribution independently while retaining baseline review comparison.

## 11 · Memory and knowledge retrieval

- [ ] Extend existing memory storage and distillation with provenance, confirmation, expiry, user correction and deletion. Keep durable preferences separate from thread state, historical evidence and library passages. Refresh balances, positions and prices on demand.
- [ ] Benchmark existing SQLite FTS5/BM25 in `assistant-market/options-library.ts` on bilingual queries with reviewed source/page labels. Test metadata filtering, semantic retrieval and rank fusion. Compare pgvector feasibility, index size, embedding cost, update time and recall at five results. Use only approved library content. Keep private conversations out of the shared index.
- [ ] Version indexes by source digest and embedding model. Preserve exact page citations. Fall back to lexical retrieval on timeout or unavailable embeddings. Adopt hybrid retrieval only if held-out recall improves without reducing citation accuracy or exceeding latency and cost budgets.

**Exit** — Corrected preferences supersede old ones, deletion removes derived user memory, stale balances never become facts, citations resolve to reviewed pages. Record the retrieval decision even if lexical search wins.

## 12 · Evaluation and production release

- [ ] Extend `packages/server/src/assistant-eval/` from the 14 baseline fixtures to at least 100 distinct cases. Add multi-turn transcripts, selection changes, observed tool assertions by run ID and synthetic historical snapshots. Keep a held-out set. Convert reviewed negative feedback into de-identified synthetic regressions.
- [ ] Allocate 20 cases to bilingual continuity and dashboard references, 20 to accounting and attribution, 15 to quality and missing data, 15 to tool choice and cross-venue normalization, 10 to isolation and untrusted input, 10 to memory and citations and 10 to latency and payload regressions. Include English and Spanish throughout.
- [ ] Compare three samples per fixture with identical model and tool configuration. Record pass rate by category, worst failures, prompt and output tokens, cached tokens, tool cost, total model cost and cost per passing answer. Estimate spend from the dry run and current configured rates before any paid suite.

| Measure | Proposed target |
|---|---|
| Correct deterministic calculations and isolation tests | 100%, zero data leaks |
| End-to-end graded answers | At least 95% overall, no critical regression |
| Warm public cache hit p95 | Under 10 ms |
| History and summary SQL p95 | Under 30 ms each |
| Simple / complex preparation p95 | Under 200 ms / 1 second |
| Simple first token p95 | Under 2 seconds, report gateway contribution separately |
| Matched unnecessary prompt input | 40–60% reduction on over-fetching fixtures with unchanged required evidence |

These targets are hypotheses. Freeze measured release thresholds after PR 01 and document any changes. Keep correctness and isolation mandatory.

### Verification commands

Run from the repository root. After manifest edits run `pnpm install`. Rebuild changed shared packages before testing consumers. Use a disposable local PostgreSQL instance configured through `TEST_DATABASE_URL` for the PostgreSQL suite.

```bash
pnpm --filter @oggregator/protocol build
pnpm --filter @oggregator/core build
pnpm --filter @oggregator/db build
pnpm --filter @oggregator/db test:pg
pnpm --filter @oggregator/server eval:assistant -- --dry-run
pnpm --filter @oggregator/web build
pnpm precommit
```

For the model-backed run configure the isolated evaluation profile and token per [EVAL.md](./src/assistant-eval/EVAL.md). Disable live market fallback for reproducible comparisons. This step consumes model tokens.

```bash
pnpm --filter @oggregator/server eval:assistant -- --mcp eval --live-api-url none --samples 3
```

### Release sequence and recovery

1. [ ] Rehearse backup and restore, migrations, backfill, reconciliation and rollback on a staging copy. Keep old readers compatible with all additive schema changes.
2. [ ] Deploy telemetry first. Ship independent default-off switches for summaries, planner, selection, tools, attribution, retrieval and caching. Shadow deterministic reads only. Avoid duplicate paid model calls.
3. [ ] Enable one switch at a time internally, then stable account cohorts of 5%, 25% and 100%. Observe at least one full sync cycle and a representative request sample at each stage. Refresh Hermes tool discovery after registry changes and smoke-test both legacy and new clients.
4. [ ] Immediately disable affected features on isolation failure, wrong account scope, unreconciled totals or stale values presented as current. Pause expansion for p95 or cost per successful answer above the agreed budget. Revert to prior readers, planner and tool registry. Preserve raw fills, snapshots and audit evidence.
5. [ ] Publish before/after metrics, migration status, known limitations, operating cost and rollback evidence. Remove obsolete paths only after a stable observation period and a separate review.

## 13 · Scale and model decision

- [ ] **Redis** — Compare process-local reuse against shared caching under multiple replicas. Measure hit rate, network overhead, memory, eviction, invalidation lag and monthly cost. Adopt only with demonstrated net benefit. Start with public data, versioned keys and fallback on outage.
- [ ] **Fine-tuning** — Categorize remaining errors after context and retrieval changes. Trial only persistent behavioral failures on approved de-identified examples with held-out bilingual tests. Compare accuracy, latency, cost per passing answer, training cost and model rollback. Keep live facts in platform tools.
- [ ] Record go/no-go for both, including break-even request volume, operational owner, fallback and additional implementation estimates. Retain the current stack when evidence is insufficient.

**Definition of done** — Every PR has reproducible tests or a documented experiment result, all mandatory checks pass, production cohorts meet agreed thresholds, operators can revert each feature independently and optional investments have recorded decisions.
