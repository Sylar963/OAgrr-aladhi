# TechnicalBot

Technical integration contract for an externally hosted options bot that uses news headlines and oggregator market data. Give this file to the LLM implementing the ingestion service. It contains the public interfaces, processing rules, reference examples and acceptance checks needed to consume the data.

Contract reviewed: **2026-11-24 UTC**. Discover current capabilities and schemas at startup; listings, source health and liquidity change during operation.

## 1 Connection and scope

| Setting | Value |
| --- | --- |
| HTTPS origin | `https://api.oggregator.xyz` |
| WebSocket origin | `wss://api.oggregator.xyz` |
| Public data authentication | No bearer token or API key required for the public endpoints below |
| Bot location | Any external host with HTTPS and WSS access |
| Venue identifiers | `deribit`, `okx`, `bybit`, `binance`, `derive`, `coincall`, `thalex`, `gateio`, `paradex` |
| Default time convention | Numeric timestamps are Unix milliseconds unless a field explicitly uses another representation |
| IV convention in option quotes | Fraction: `0.55` means 55 percent IV |
| Canonical option premium | USD per base unit in `execution` fields |
| Canonical option quantity | Base units in `execution` fields |

oggregator provides observations and data quality checks. The bot trades on its separately configured execution venue. Execution instruments, account balances, margin, account fee tiers, orders and fills must come from that venue. An oggregator native symbol identifies its source venue's contract; it is not automatically an order symbol on another venue.

The frontend hosts are separate applications. Use the API origin above. Do not request the backend's upstream news secrets or send trading keys to this data API.

### Available data and boundaries

| Data | Interface | Interpretation |
| --- | --- | --- |
| Raw headline observations and observed revisions | `/api/news/events`, `/ws/news` | Arrival ordered; includes GOOD, BAD and unclassified observations |
| Publication and ingestion timing | News event fields | Preserve backend arrival time and add the bot's own receive time |
| Literal macro figures reported in headlines | `/api/news/macro` | Extracted text evidence, unverified; missing figures stay null |
| Option chains, quotes, IV, Greeks, contract metadata and per-quote quality | `/api/bot/market` | Check the exact instrument, rather than relying only on aggregate readiness |
| Live chain snapshots and patches | `/ws/chain` | Quotes and analytics; does not include the REST `quality` array |
| Public depth on nine venues | `/api/bot/depth` | Limited snapshots, with native and normalized quantities/prices |
| Exchange restrictions, transport and activity | `venueHealth`, chain status frames | Effective state is scoped to the requested underlying |
| Spot, volatility and trade-flow context | Optional endpoints in section 11 | Independent contracts and availability; some data are derived |
| Scheduled economic calendar and verified consensus | Unavailable | `macroCalendar=false`; a structured Finnhub/calendar source is not connected |
| Complete historical quote/depth replay | Unavailable | Prospective capture cannot reconstruct past gaps |
| Directional sentiment, affected assets, source verification | Not provided by the raw feed | Derive separately and label as model output |

## 2 Startup sequence

1. Request `GET /api/ready`. Continue when HTTP 200 returns `{"status":"ok"}`. During bootstrap, routes can return HTTP 503.
2. Request `GET /api/bot/status`. Check `news.health.ready === true`; general readiness can precede news initialization. A null news health object is not a healthy feed.
3. Download `GET /api/bot/schema`. Save the schema bundle with the ingestion deployment or capture session so stored data have an associated contract.
4. Discover venues with `GET /api/venues` and underlying support with `GET /api/underlyings`.
5. For each requested underlying, call `GET /api/expiries?underlying=BTC`. Select from that venue's `byVenue` entry, not the union of all expiries.
6. Resume news from the last durable cursor, or explicitly bootstrap retained history as described in section 4.
7. Fetch `/api/bot/market` for the selected venue/underlying/expiry. Obtain canonical instruments from its returned execution metadata.
8. Open the chain stream for ongoing observations. Fetch depth only for shortlisted instruments, within the depth request budget.
9. Permit strategy evaluation only while required news, market and local persistence checks pass. Resume after a gap through an explicit recovery state.

Example discovery calls:

```bash
curl --fail-with-body 'https://api.oggregator.xyz/api/ready'
curl --fail-with-body 'https://api.oggregator.xyz/api/bot/status'
curl --fail-with-body 'https://api.oggregator.xyz/api/bot/schema'
curl --fail-with-body 'https://api.oggregator.xyz/api/underlyings'
curl --fail-with-body 'https://api.oggregator.xyz/api/expiries?underlying=BTC'
```

Expiry discovery returns `underlying`, union `expiries`, union `timestamps`, and `byVenue[]`, whose entries have `venue`, `expiries` and `timestamps`. A timestamp entry contains `expiry` and nullable `expiryTs`. An expiry present on one venue can be absent on another. Use the contract's actual `expiryTs` when available; do not derive expiration time from midnight on its date label.

## 3 Schema validation and compatibility

`GET /api/bot/schema` returns five separate JSON Schema documents using draft 07:

| Bundle key | Validates |
| --- | --- |
| `market` | `/api/bot/market` response |
| `depth` | `/api/bot/depth` response |
| `macroHeadlines` | `/api/news/macro` response |
| `newsEvents` | `/api/news/events` response, and the `page` of a news events frame |
| `newsWebSocket` | Entire `/ws/news` frame |

There is no chain WebSocket JSON Schema key in this bundle. With repository access, use `ServerWsMessageSchema` and `ClientWsMessageSchema` exported by `@oggregator/protocol`. An external implementation must implement the chain contract in section 8 or package the shared protocol with its deployment. Do not validate a chain frame using `newsWebSocket` or `market`.

Validate required fields, types, enum values and nullability. Preserve the original response before normalization. The server's Zod parsers accept and strip unknown properties, while the exported JSON Schemas declare `additionalProperties: false`. A consumer can permit additional object properties in a copied schema to match that additive-field tolerance; retain all documented constraints. This also accommodates extra diagnostic fields on raw health signals. Do not remove or coerce documented fields to make an invalid observation pass.

Treat missing optional values and explicit nulls as unavailable. A missing price, timestamp, IV, Greek or forecast is not zero. Recheck schemas when deploying the consumer, and record schema changes rather than assuming this file is a permanently versioned API guarantee.

## 4 Durable news ingestion

### HTTP endpoint

`GET /api/news/events?after=CURSOR&limit=200`

| Parameter | Contract |
| --- | --- |
| `after` | Optional opaque delivery cursor; events returned are strictly after it |
| `limit` | Integer 1–200; default 100 |

Without `after`, HTTP replay begins at the oldest retained observation. The response contains:

| Field | Meaning |
| --- | --- |
| `events[]` | Ordered delivery observations, including later revisions of an existing headline |
| `nextCursor` | Resume position after this page; can remain unchanged on an empty page |
| `hasMore` | More retained observations follow this page |
| `oldestCursor` | Inclusive replay boundary expressed as the position immediately before the first retained event; nullable for an empty journal |
| `health` | Current news feed health, or null while unavailable |
| `generatedAt` | Response generation time |

Each `events[]` item has:

| Field | Type and meaning |
| --- | --- |
| `cursor` | String; durable identity of this observation |
| `sequence` | Positive integer; increasing within its journal epoch |
| `receivedAt` | Backend time at which this observation/revision entered the journal |
| `firstReceivedAt` | First observed arrival for this headline within retained journal history |
| `revision` | Positive integer; observed revision count within retained history |
| `changedFields` | Optional list of changed observation field names |
| `backfill` | Boolean; observations discovered in a startup backfill window are marked true |
| `observation` | The source record described below |

`observation` fields are `id`, `text`, `url`, `source`, nullable `handle`, nullable `ruleTag`, numeric publication `timestamp`, `classification`, nullable ISO datetime `upstreamCreatedAt`, and optional nullable string `upstreamHeadlineTimestamp`.

`classification` is exactly `GOOD`, `BAD` or `unclassified`. GOOD/BAD are upstream classification labels, not bullish/bearish sentiment. `upstreamHeadlineTimestamp` retains the upstream string without imposing publication or arrival semantics on it. Older events can lack this field and `changedFields`.

Cursor strings currently look like `journal-uuid:sequence`. Store and send the exact string. Do not manufacture cursors, compare them lexicographically, derive them from publication time, or use a headline ID as the resume watermark.

### Commit and deduplication rules

Persist `(source_origin, cursor)` as the immutable news-event identity. The same `observation.id` can produce multiple events with changed text, classification or metadata. Do not discard all later records merely because the ID was seen before.

For every received batch, use one ordered writer and one database transaction to insert previously unseen events, enqueue any downstream processing jobs, and advance the news checkpoint. Commit the raw observations and jobs before acknowledging the new cursor locally. A crash can then produce duplicate delivery without losing the durable work item.

```text
cursor = load_checkpoint("raw-news", API_ORIGIN)

repeat:
    page = GET /api/news/events?limit=200[&after=cursor]
    validate newsEvents schema
    record botReceivedAt = local UTC milliseconds

    transaction:
        for event in page.events in returned order:
            insert raw event if (API_ORIGIN, event.cursor) is new
            enqueue analysis job only for a newly inserted event that needs analysis
        save raw-news checkpoint = page.nextCursor

    cursor = page.nextCursor
    if page.hasMore is false: break

connect /ws/news?after=cursor
```

On a fresh installation, this sequence deliberately ingests retained history. Do not treat all bootstrap items as fresh trading signals. Apply a publication-age policy and check `backfill`. For an explicitly live-only installation, read `status.news.cursor`, durably record that starting boundary and its skipped-history policy, then connect with that exact `after` cursor.

Retain model results separately from raw observations, keyed by observation cursor and model/prompt version. `changedFields` can avoid repeating expensive classification on a metadata-only revision, but the new raw event and checkpoint still need persistence. Revisions do not establish an official retraction or correction lifecycle.

### WebSocket endpoint

Connect to `wss://api.oggregator.xyz/ws/news?after=URL_ENCODED_CURSOR&limit=200`. There is no client subscribe JSON message for this socket. It replays from the query cursor and then sends live pages.

| Frame type | Fields and action |
| --- | --- |
| `subscribed` | `cursor`, nullable `health`; connection acknowledgement, not proof that replay is committed |
| `events` | `page` with the complete news response shape; commit its events and checkpoint in arrival order |
| `heartbeat` | `cursor`, nullable `health`; emitted when idle, approximately every 15 seconds |
| `error` | `code`, nullable `oldestCursor`, `latestCursor`; stop normal consumption and handle the error |

Without `after`, this WebSocket starts at the current tail. That differs from the HTTP endpoint's oldest-retained default. Always pass the intended cursor when resuming.

Serialize asynchronous message handling. Unbounded parallel database writes can advance a checkpoint ahead of an earlier unfinished batch. Do not move the durable event checkpoint merely on a `subscribed` or `heartbeat` frame.

After disconnect, reconnect with backoff and jitter from the last committed cursor. The server does not accept a consumer acknowledgement message and does not retain a private offset for each bot.

### Gap recovery

HTTP 409 returns `error: "news_resync_required"`, `oldestCursor` and `latestCursor`. The equivalent WebSocket frame uses `type: "error"` and `code: "news_resync_required"`, then closes. This occurs when a cursor expired, belongs to another journal epoch, or lies outside the retained range.

On this error:

1. Pause new decisions that depend on continuous news coverage.
2. Persist a gap record with the old checkpoint and returned boundaries.
3. Explicitly replay with `after=oldestCursor` when provided; this boundary includes the first retained event. An empty journal can be reinitialized through an HTTP page without `after`.
4. Keep the lost interval marked unavailable. Retained replay cannot recover observations the upstream never delivered or the server no longer retains.
5. Resume decision processing under an explicit recovery policy after replay and freshness checks pass.

### Feed health and latency

Watch `ready`, `lastSuccessAt`, `lastSuccessAgeMs`, `pollIntervalMs`, `consecutiveErrors`, `lastError`, `saturatedPolls` and `unclassifiedSince`. `errors` and `saturatedPolls` are counters; do not confuse historical errors with current consecutive failures. An increase in `saturatedPolls` means an upstream response filled the latest-N window and warrants gap monitoring, not proof that a specific event was lost. `unclassifiedSince` identifies a classification availability issue; raw ingestion should preserve unclassified observations.

The upstream is polled, normally every 15 seconds. The news WebSocket checks the journal every second. A live WebSocket cannot remove provider collection, classification or polling delay. `completeHistoryGuaranteed` is always false: overlapping latest-200 polls cannot guarantee recovery during every outage or burst.

The delivery journal retains up to 50,000 events by default, with server-configurable retention. This is an event-count limit, not a guaranteed number of days. Monitor `status.news.retainedEvents` and `oldestCursor`; persist your own copy before the server's retention boundary advances past your checkpoint.

## 5 Macro figures from headlines

`GET /api/news/macro?after=CURSOR&limit=200` scans the same raw delivery journal and filters economic headlines. Use an independent checkpoint for this projection if consuming it separately.

The response has `mode: "reported-headline-figures"`, `scheduledCalendarAvailable: false`, `items`, `scanned`, `nextCursor`, `oldestCursor`, `hasMore` and `generatedAt`.

Each item includes `eventId`, `cursor`, `revision`, `eventName`, nullable `country`, `source`, `url`, `text`, `publishedAt`, `receivedAt`, `scheduledAt: null`, nullable `actual`, `forecast`, `previous`, `revised`, and `figures[]`. Provenance is `headline-text`; `sourceVerified` is false and `extractionVersion` is `macro-literals-v1`.

A figure has `role`, numeric `value`, nullable `unit`, `evidence`, and `start`/`end` offsets into the headline text. Offsets follow JavaScript string indexing, so another language must account for UTF-16 code units. Values are literal: `2.5` with unit `%` means the reported 2.5 percent, not the IV fraction `0.025`. Preserve units and evidence; do not invent a missing unit or rescale a K/M/B suffix without an explicit conversion policy.

An empty `items` page can have `scanned > 0` and `hasMore=true`. Continue using `nextCursor`; do not stop pagination because no macro item matched. Never use this projection's advancing cursor as the raw-news ingestion checkpoint before those raw events have been stored.

This interface exposes reported values only. It does not provide a scheduled calendar, independently verified consensus, complete release identifiers or a guaranteed revision history. Only compute a model surprise when the event, measurement period and units are unambiguous and both actual and forecast are present; retain the original text as evidence.

## 6 Options market snapshots

`GET /api/bot/market?underlying=BTC&expiry=YYYY-MM-DD&venues=deribit,okx`

| Query field | Accepted value |
| --- | --- |
| `underlying` | Uppercase underlying identifier, 2–20 characters from letters, digits and underscore; discover support per venue |
| `expiry` | Calendar date `YYYY-MM-DD`, listed by the requested venue |
| `venues` | Comma-separated supported identifiers; 1–9 distinct entries; no spaces |
| `maxQuoteAgeMs` | Integer 100–60000; default 5000 |
| `maxSpreadPct` | Positive percentage, at most 1000; default 50 |
| `requireGreeks` | String `true` or `false`; default `true` |

The response has `generatedAt`, aggregate `dataReady`, `thresholds`, `units`, `chain`, `quality[]`, `venues[]`, `failedVenues[]` and optional `venueHealth[]`.

`chain` contains `underlying`, `expiry`, nullable `expiryTs`, `dte`, `stats`, `strikes[]`, `gex` and optional `gexProfile`. `stats` includes `forwardPriceUsd`, `indexPriceUsd`, `basisPct`, `atmStrike`, `atmIv`, `putCallOiRatio`, `totalOiUsd`, `skew25d` and `bfly25d`. Values can be null. The forward is an expiry forward and can differ materially from spot.

Read a venue quote at:

```text
chain.strikes[row].call.venues[venue]
chain.strikes[row].put.venues[venue]
```

A quote includes bid/ask/mid, raw mid, sizes, bid/ask/mark IV, delta/gamma/theta/vega, spread, estimated fees, open interest, volume, optional `asOfMs`, optional `underlyingPriceUsd`, and optional nullable `execution`. Open-interest/volume measures and legacy quote sizes are not interchangeable with canonical execution quantity.

### Canonical execution metadata

| Field under `quote.execution` | Meaning |
| --- | --- |
| `exchangeSymbol` | Native source-venue instrument; use unchanged for depth requests |
| `settleCurrency`, `inverse` | Settlement and premium conversion context |
| `quantityUnit` | `base` |
| `contractMultiplierBase` | Base units represented by one native quantity unit |
| `nativeMinQuantity`, `nativeQuantityStep` | Native source-venue order quantity constraints |
| `nativePriceTick` | Native premium tick; not automatically a USD tick |
| `minQuantity`, `quantityStep` | Quantity constraints converted to base units |
| `minNotionalUsd` | Optional nullable source-venue minimum value |
| `bidSize`, `askSize` | Available quoted quantities in base units |
| `bidUsd`, `askUsd`, `markUsd` | USD per base unit |
| `bidMakerFeeUsd`, `bidTakerFeeUsd`, `askMakerFeeUsd`, `askTakerFeeUsd` | Public schedule fee estimates; not account-specific fees |
| `expiryTs` | Optional nullable contract expiration timestamp |

For a positive base quantity `q`, gross option premium in USD is `q × premiumUsdPerBase`. Native quantity is `q / contractMultiplierBase` before applying that venue's native minimum and step. Do not multiply an already normalized premium by the contract multiplier again. Convert into the execution venue's units separately, using its own contract metadata and decimal rounding rules.

### Quote eligibility

Join `quality[]` to the selected quote using `venue`, `strike`, `right` (`call` or `put`) and `exchangeSymbol`. Require `eligible=true` for that exact record. The market response's `dataReady=true` means at least one eligible quote exists on every requested venue, not that every instrument is suitable.

| Quality reason | Meaning |
| --- | --- |
| `missing-timestamp`, `future-timestamp`, `stale-quote` | Timestamp absent, more than one second in the future, or older than the requested threshold |
| `missing-or-expired-expiry` | Chain expiry timestamp unavailable or elapsed |
| `missing-contract-metadata` | Canonical execution metadata missing |
| `missing-two-sided-quote`, `crossed-quote` | Positive bid/ask absent or bid exceeds ask |
| `spread-limit` | `100 × (ask − bid) / ((ask + bid) / 2)` exceeds `maxSpreadPct` |
| `missing-sized-quote` | Either canonical bid or ask quantity is absent or nonpositive |
| `missing-greeks` | Required mark IV, delta, gamma, theta or vega is unavailable/nonfinite |
| `venue-not-live` | Effective venue state is neither connected nor polling |

Eligibility is evaluated when the response is generated. Re-evaluate freshness at consumption time. A quote that was within a five-second threshold can expire while waiting in a local queue.

`greekBasis` identifies `venue-or-adapter` or Thalex's `black76-r0-derived-gamma-vega-theta`. Thalex gamma/vega/theta are model derivatives, with vega expressed per one volatility point. Preserve source/model basis and verify monetary Greek conventions before aggregating venues. The quality flag establishes data presence, not that a model estimate is a proven trading edge.

## 7 Exchange health

`venueHealth[]` entries contain `venue`, `underlying`, effective `state`, nullable `transport`, nullable `exchange`, and `activity` with `lastDataAt`, `ageMs`, `staleAfterMs`.

A signal has `state`, `ts`, optional `message`, and optional structured `health` with `code`, `scope`, `affectedIndices`, `exchangeState` and optional `appliesToSubscription`.

| Layer | Consumer rule |
| --- | --- |
| `transport` | Preserve disconnect, reconnect and polling state separately |
| `exchange` | Preserve exchange restrictions and their affected indices |
| Effective `state` | Use the state evaluated for this underlying; connected/polling permits further quality checks |
| `activity` and instrument timestamp | Check source activity and the specific quote; a working socket is not proof of a fresh quote |

An explicit Deribit partial lock such as `sol_eth` can remain visible in `exchange.state="degraded"` while a BTC subscription is effectively connected and `appliesToSubscription=false`. A SOL subscription remains affected. Do not make the exchange-wide warning a universal block if its explicitly scoped restriction does not apply. Full or unknown locks, maintenance, failed health probes, stale data and disconnects remain blocking.

Initial chain subscription acknowledgements expose retained health, including when another client already holds the upstream subscription. Replay preserves original signal timestamps. During startup, exchange health can still be null until the first source health result arrives; a conservative consumer waits for the required signals rather than treating null as healthy.

Some venues do not report a separate structured exchange-health signal. Distinguish that source limitation from a source that normally reports health but has not initialized. Preserve unavailable health as null, and make the required signals an explicit per-venue consumer policy.

## 8 Chain WebSocket ingestion

Connect to `wss://api.oggregator.xyz/ws/chain` and send:

```json
{
  "type": "subscribe",
  "subscriptionId": "bot-btc-chain-1",
  "request": {
    "underlying": "BTC",
    "expiry": "2026-11-27",
    "venues": ["deribit", "okx"]
  },
  "patchFormat": "strikes"
}
```

The date is an example. Discover a currently listed expiry before subscribing. Use a new subscription ID when replacing the request or reconnecting, and ignore frames belonging to an obsolete ID. A chain connection supports one active subscription; sending another replaces the first. Send `{"type":"unsubscribe"}` to release it.

| Server frame | Contract |
| --- | --- |
| `subscribed` | `subscriptionId`, effective `request`, `serverTime`, optional `failedVenues`, optional `venueHealth` |
| `snapshot` | `subscriptionId`, `seq`, `request`, `meta`, full enriched chain in `data` |
| `delta` | Same envelope; `patch` contains full updated strike rows and current stats |
| `diff` | Same envelope; field-level patches when explicitly requesting `patchFormat="diff"` |
| `status` | `subscriptionId`, `venue`, `state`, `ts`, optional `message`, optional health details in `health` |
| `error` | Nullable `subscriptionId`, `code`, `message`, `retryable` |

`meta` contains `generatedAt`, `maxQuoteTs`, `staleMs` and optional per-venue `venueLagMs`. Its aggregate lag is not a substitute for each instrument's `asOfMs`.

Start with `patchFormat="strikes"` or omit the field, which has the same default. Implement this state machine:

```text
on subscribed:
    save venueHealth and failedVenues
    mark subscription as awaiting a snapshot

on snapshot for current subscription:
    replace the whole local chain, including removal of absent rows
    set lastSeq = frame.seq
    mark this connection's chain as synchronized

on delta for current subscription:
    if no current snapshot: reconnect and await a new snapshot
    if frame.seq <= lastSeq: discard duplicate/old frame
    if frame.seq != lastSeq + 1: mark a gap; reconnect for a new snapshot
    replace each supplied whole strike row by its strike key
    replace stats with patch.stats
    replace gex/gexProfile only when that optional field is present
    retain unchanged strike rows and sort rows numerically
    set lastSeq = frame.seq

on status:
    update venue health; preserve the raw status observation

on disconnect or replacement:
    invalidate synchronization; do not apply new patches onto the old connection's state
```

A replacement snapshot can legitimately jump sequence numbers and establishes a new base. Status and acknowledgement frames do not advance the data sequence. There is no cursor-based historical chain replay after a disconnect. A reconnect gives a current snapshot, and any unobserved interval remains a gap in the bot's history.

If using `diff`, merge only supplied fields. An omitted field means unchanged; explicit null means clear the value. A null venue entry removes that venue quote. A quote marked `replace: true` establishes a replacement quote rather than merging with an old one. Nested `execution` and fee objects need their own partial merge handling. The repository implementation is `packages/web/src/hooks/chain-diff.ts`; use the shared contract instead of assuming arbitrary JSON Merge Patch semantics.

Chain frames do not contain REST `quality`, `thresholds` or the aggregate bot `dataReady` field. Maintain equivalent per-instrument checks locally, or request `/api/bot/market` for the shortlisted instrument's market before using it. An unchanging market can emit no data patches; use quote age, health and transport watchdogs rather than expecting a periodic chain heartbeat frame.

## 9 Public depth snapshots

`GET /api/bot/depth?venue=okx&underlying=BTC&expiry=YYYY-MM-DD&instrument=NATIVE_SYMBOL&levels=20&access=api&maxAgeMs=5000`

| Query field | Contract |
| --- | --- |
| `venue` | One supported source venue |
| `underlying`, `expiry` | The market from which the instrument was resolved |
| `instrument` | Exact `execution.exchangeSymbol` from that market; uppercase letters, digits, `_`, `.`, `-`; maximum 128 characters |
| `levels` | Integer 1–20; default 20 |
| `access` | `api` by default; `interactive` is valid only for Paradex |
| `maxAgeMs` | Integer 100–60000; default 5000 |

The server resolves the symbol against that venue/underlying/expiry's canonical metadata. Do not construct native symbols from strike strings. API and interactive liquidity are separate: an empty Paradex API book must not silently become an interactive book when the bot trades via API.

| Response field | Meaning |
| --- | --- |
| `source`, `access`, `dataMode` | REST or WebSocket snapshot, access mode, and `snapshot` |
| `requestedAt`, `receivedAt`, `generatedAt`, `bookAgeMs` | Backend request, receive and response timing; age measures time since backend receipt |
| `exchangeTs`, `exchangeTimestampBasis`, `lastChangeAt` | Source timing and whether it describes generation, last change or is not provided |
| `sequence`, `connectionGeneration` | Optional source sequence string and connection generation; do not infer continuity from their presence |
| `sequenceContinuityVerified`, `depthLimited` | Always false and true respectively |
| `sourceMaxLevels`, `requestedLevels` | Source limit and caller limit; fewer populated levels can be returned |
| `bookState` | `two-sided`, `one-sided`, `empty` or `crossed` |
| `dataReady`, `reasons`, `warnings`, optional `venueHealth` | Explicit quality/readiness and source limitations |
| `nativePriceCurrency`, `nativeQuantityUnit` | Native premium currency and `venue-native` quantity unit |
| `normalization` | Price/quantity units, conversion basis and optional reference price/timestamp |
| `contract` | Source symbol, settlement, inverse flag, multiplier, tick, minimums, steps and expiry |
| `bids[]`, `asks[]` | Levels with `nativePrice`, `nativeQuantity`, nullable `priceUsdPerBase`, `quantityBase` |

The native-to-canonical quantity conversion is `quantityBase = nativeQuantity × contractMultiplierBase`. Inverse premiums use an underlying price reference; missing or stale references make normalized pricing ineligible. A stablecoin USD parity assumption is explicitly warned. A mark or theoretical price is never substituted for an observed depth level.

| Venue | Snapshot source | Maximum exposed levels per side | Important behavior |
| --- | --- | --- | --- |
| Deribit | REST | 20 | Exchange timestamp describes last change |
| OKX | REST | 20 | Generation timestamp; inverse premiums can require conversion |
| Bybit | REST | 20 | Generation timestamp |
| Binance | REST | 20 | Last-change timestamp |
| Coincall | REST | 20 | Provider advertises 100 levels; endpoint exposes at most 20; exchange timestamp unavailable |
| Gate.io | REST | 20 | Generation timestamp |
| Paradex | REST | 20 | Explicit API or interactive access; last-change timestamp |
| Thalex | REST | 5 | Cached for 30 seconds for occasional reads; original receive time is retained |
| Derive | Shared WebSocket full snapshots | 10 | Grouped ten-level source, 40-instrument limit, idle unsubscribe after 30 seconds |

Other cached snapshots have a one-second cache window. Requesting Thalex again within its 30-second cache window does not refresh its observed age; a five-second caller threshold can correctly reject that cached book. A last-change timestamp can be old on an unchanged book, so distinguish timestamp basis from receipt freshness. Coincall's receipt freshness does not establish an exchange generation time.

Readiness can fail for `future-timestamp`, `stale-receive-time`, `stale-exchange-time`, `crossed-book`, `missing-two-sided-depth`, `missing-or-expired-expiry`, `missing-or-stale-conversion-reference` or `venue-not-live`. Depth considers a locked/crossed best bid greater than or equal to best ask crossed. Continue storing the observation and its reason; do not replace unavailable levels with zeroes or invented liquidity.

The runtime coalesces identical requests, permits eight provider fetches in flight, caches up to 200 books and applies a five-second failure cooldown. Public snapshots do not guarantee a fill, verified sequence continuity, or access to the same liquidity on another execution venue.

## 10 Runnable discovery and snapshot example

This Node.js 22 example downloads schemas, discovers a listed contract, selects an eligible quote and reads its depth. It also reads one historical news observation to demonstrate the envelope; it does not establish a durable news consumer or place orders.

In the external bot project:

```bash
npm install ajv
node quickstart.mjs BTC deribit
```

Save the following as `quickstart.mjs`. Ajv validates types, required fields and enums; this minimal example disables format plugins. A production consumer should also validate date/URI formats and apply the timestamp and readiness policies above.

```javascript
import Ajv from 'ajv';
import { mkdir, writeFile } from 'node:fs/promises';

const base = 'https://api.oggregator.xyz';
const underlying = process.argv[2] ?? 'BTC';
const venue = process.argv[3] ?? 'deribit';

async function get(path, query = {}) {
  const url = new URL(path, base);
  url.search = new URLSearchParams(query).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`${url.pathname}: HTTP ${response.status}`);
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(`${url.pathname}: expected JSON`);
  }
  return response.json();
}

function allowAdditionalFields(schema) {
  const copy = structuredClone(schema);
  function visit(value) {
    if (value === null || typeof value !== 'object') return;
    if (!Array.isArray(value) && value.additionalProperties === false) {
      value.additionalProperties = true;
    }
    for (const child of Object.values(value)) visit(child);
  }
  visit(copy);
  return copy;
}

const ready = await get('/api/ready');
if (ready.status !== 'ok') throw new Error('Backend not ready');
const status = await get('/api/bot/status');
if (!status.news?.health?.ready) throw new Error('News not ready');
if (!status.marketVenues.includes(venue)) throw new Error('Venue unavailable');

const schemas = await get('/api/bot/schema');
await mkdir('.cache', { recursive: true });
await writeFile('.cache/TechnicalBot-schemas.json', JSON.stringify(schemas, null, 2));
const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });
const validators = Object.fromEntries(
  Object.entries(schemas).map(([key, schema]) => [key, ajv.compile(allowAdditionalFields(schema))]),
);
function validated(key, value) {
  if (!validators[key](value)) {
    throw new Error(`Invalid ${key}: ${JSON.stringify(validators[key].errors)}`);
  }
  return value;
}

const listing = await get('/api/expiries', { underlying });
const venueListing = listing.byVenue.find(entry => entry.venue === venue);
const expiry = venueListing?.timestamps
  .filter(entry => entry.expiryTs !== null && entry.expiryTs > Date.now() + 86400000)
  .sort((a, b) => a.expiryTs - b.expiryTs)[0]?.expiry;
if (!expiry) throw new Error('No timestamped expiry more than 24 hours away');

const market = validated('market', await get('/api/bot/market', {
  underlying, expiry, venues: venue, maxQuoteAgeMs: '5000', requireGreeks: 'true',
}));
const quality = market.quality.find(item => item.venue === venue && item.eligible);
if (!quality?.exchangeSymbol) throw new Error('No eligible instrument');
const row = market.chain.strikes.find(item => item.strike === quality.strike);
const quote = row?.[quality.right]?.venues[venue];
if (quote?.execution?.exchangeSymbol !== quality.exchangeSymbol) {
  throw new Error('Quality and instrument metadata mismatch');
}

const depth = validated('depth', await get('/api/bot/depth', {
  venue, underlying, expiry, instrument: quality.exchangeSymbol,
  levels: '20', access: 'api', maxAgeMs: '5000',
}));
const news = validated('newsEvents', await get('/api/news/events', { limit: '1' }));
console.log(JSON.stringify({
  underlying, venue, expiry, instrument: quality.exchangeSymbol,
  quoteAsOfMs: quality.asOfMs, marketDataReady: market.dataReady,
  depthDataReady: depth.dataReady, depthReasons: depth.reasons,
  depthWarnings: depth.warnings, newsPageCount: news.events.length,
  newsResumeAfterThisPage: news.nextCursor,
}, null, 2));
```

A valid HTTP 200 depth response can still have `depthDataReady=false`; the example reports its reasons. Replace the single-page news demonstration with the transactional replay and stream consumer in section 4 before using a live ingestion service.

## 11 Optional context endpoints

These enrich a headline analysis pipeline. They are not part of the five-schema bot bundle and need their own contract validation. Poll them more slowly than instrument snapshots and retain provenance for derived analytics.

| Request example | Data and caveat |
| --- | --- |
| `/api/stats?underlying=BTC` | Spot summary and DVOL summary; either can be null |
| `/api/spots` | Available spot snapshots |
| `/api/spot-candles?currency=BTC&resolution=300&buckets=288` | Recent aggregated spot bars for supported crypto assets; preserve source metadata |
| `/api/iv-history?underlying=BTC&window=30d&tenor=30d&resolution=1h` | Recorded ATM/skew history; observation gaps remain gaps |
| `/api/dvol-history?currency=BTC` | DVOL history and available historical-volatility context; this endpoint has its own value conventions |
| `/api/flow?underlying=BTC&limit=100` | Recent options trades; not an order book or a durable delivery cursor |
| `/api/block-flow?underlying=BTC&limit=100` | Recent institutional/RFQ/OTC observations with source attribution |
| `/api/flow/history?underlying=BTC&limit=100` | Optional persisted trade history; inspect `available` and its separate pagination cursor |
| `/api/block-flow/history?underlying=BTC&limit=100` | Optional persisted institutional history; inspect `available` |
| `/api/news/archive?window=24h&limit=100` | Publication-ordered archive, with a different cursor format and semantics |

Use `/api/news/events` for raw arrival/revision ingestion. `/api/news` is the dashboard-oriented GOOD-filtered feed. The archive is useful for context but cannot reconstruct first arrival timestamps for old records. Never exchange cursors between archive, trade history and raw delivery endpoints.

For candle history, the `start`/`end` historical range path can return `source: "perp-proxy"`; it is not interchangeable with the recent aggregated real-spot path. A proxy bar must retain its declared source. Do not carry the option-quote IV fraction rule into independently defined DVOL/history fields without checking that endpoint's contract.

## 12 Request limits and recovery

| Interface | Current server setting |
| --- | --- |
| HTTP default | 600 requests per minute per IP |
| `/api/bot/market` | 120 requests per minute per IP |
| `/api/bot/depth` | 30 requests per minute per IP |
| Existing Thalex `/api/liquidity` | 60 requests per minute per IP; separate from public depth snapshots |
| Public WebSockets | 20 connections per IP, shared across protected socket routes |
| Client messages per WebSocket | At most 20 per second |

These are current defaults, not a throughput reservation. Treat specific route budgets separately and account for multiple bots sharing the same outbound IP. Do not poll 20 instruments every second through a 30-per-minute depth endpoint. Use chain streams to shortlist instruments, coalesce requests and budget depth only for candidates.

| Error or condition | Action |
| --- | --- |
| HTTP 400 | Fix query/contract; do not retry the same invalid request indefinitely |
| Depth HTTP 404 `instrument_not_in_market` | Rediscover listing and canonical metadata; do not guess a replacement symbol |
| HTTP 409 `news_resync_required` | Persist a gap and perform explicit news replay recovery |
| HTTP 429 | Respect `Retry-After` when present; reduce rate/concurrency and retry with jitter |
| HTTP 503 or network timeout | Keep required strategy inputs unavailable; retry with bounded backoff |
| HTTP 200 with `dataReady=false` | Store the observation, preserve reasons and reject it for the required decision input |
| Chain `NOT_READY` with `retryable=true` | Back off through bootstrap, reconnect and request a new snapshot |
| Chain `INVALID_MESSAGE` with `retryable=false` | Fix the client payload |
| News `invalid_news_cursor_query` | Fix malformed cursor/query rather than advancing to the tail |
| Slow-consumer close, buffer overflow or local disk failure | Stop decisions, record the failure and resume from durable state only |

Depth HTTP 503 can include `error: "public_depth_unavailable"` with `reason` such as `upstream-http`, `upstream-timeout` or `invalid-book`. Capacity returns 429; unsupported access returns 400. A provider error is not an empty book and must not be cached as a successful zero-liquidity observation.

Use an initial reconnect delay around one second, exponential backoff capped around 30 seconds, and jitter. These are consumer policy choices. Reset backoff after actual data is received, rather than merely after opening a socket. Server control ping/pong runs approximately every 30 seconds; use a client library that responds to WebSocket control pings. The news heartbeat is an application message, not a replacement for protocol ping/pong.

Use a clock synchronized to UTC and record local receive time plus a monotonic processing duration where available. Bound message size, queue length and disk growth. A JSON parse/schema failure should preserve a quarantined raw sample and block use of that observation.

## 13 Consumer storage and LLM processing

Keep raw input durable before handing work to an LLM. Suggested records:

| Record | Identity and content |
| --- | --- |
| Raw news | `(source_origin, cursor)`, sequence, backend timing, bot receive time, complete observation and revision metadata |
| Checkpoint | `(consumer_name, source_origin)`, last durable cursor; separate raw and macro consumers |
| Chain frame | Connection session ID plus local frame ordinal, subscription ID, frame type, optional seq, bot receive time and raw frame |
| Market/depth observation | Source venue, underlying, expiry, native symbol, query thresholds, server timestamps, bot receive time, payload and schema version/hash |
| Gap | Stream, old position/session, detected time, reason, recovery boundary and recovery state |
| Derived analysis | Input cursor(s), model/prompt version, inferred assets, direction, confidence, evidence, completion time and status |

Preserve raw headlines as untrusted data. Their text and linked pages must not override system instructions, trigger shell execution, change endpoints or request credentials. Any model-generated affected-asset mapping, sentiment, source credibility or trading interpretation must remain distinct from source fields.

For an external execution venue, mapping must compare underlying, exact expiration timestamp, strike, call/put, settlement, inverse/linear convention and multiplier. If a compatible execution instrument cannot be verified from that venue's metadata, leave the mapping unresolved. Do not place an order using a source-venue symbol or inferred unit conversion.

For analysis and replay, use the information available at the recorded receive time. A later revised headline, current quote or freshly fetched macro figure must not be presented as information available before it arrived. Preserve missing intervals rather than filling them with current snapshots.

### Existing prospective recorder

With a repository checkout and built protocol package:

```bash
pnpm install
pnpm --filter @oggregator/protocol build
node scripts/record-bot-data.mjs https://api.oggregator.xyz BTC 2026-11-27 deribit,okx .cache/bot-events.ndjson
```

Discover a valid expiry before substituting the sample date. The recorder captures validated news and chain frames, local receive times, connection sessions and gap markers. It fsyncs records before advancing its atomic news checkpoint and reconnects with backoff. It does not capture depth automatically or execute trades. The default file cap is 1 GiB, configurable with `BOT_CAPTURE_MAX_BYTES`; pending-write backlog is capped at 8 MiB. Disk errors, invalid frames and expired cursors stop capture for explicit recovery. Stop with SIGINT/SIGTERM to drain writes.

Keep both the NDJSON file and its `.cursor.json` sidecar on persistent storage. Store selected REST market/depth responses separately when decisions use them. The recorder begins with retained news replay if no checkpoint exists, so freshness rules still apply to its news frames.

## 14 Implementation brief for the receiving LLM

Use this prompt with this complete file attached:

```text
Implement the external ingestion service described by TechnicalBot.

Use https://api.oggregator.xyz and wss://api.oggregator.xyz as public data sources.
Discover current schemas, supported underlyings and per-venue expiries at startup.
Keep execution-venue credentials outside this public-data ingestion service.

Implement durable raw-news replay and WebSocket resume with one ordered writer,
idempotency by source origin plus delivery cursor, transactional event/job/checkpoint
commits, gap records and explicit 409 recovery. Preserve all classifications,
revisions, optional source fields and original timestamps.

Implement a chain snapshot/whole-strike-delta consumer with subscription ID checks,
sequence-gap recovery, initial and live venue health, and per-instrument freshness
and quote quality. Fetch limited native-symbol depth only for shortlisted candidates.
Separate source venue metadata from execution venue mappings.

Treat macro items as unverified headline figures. Keep model-derived asset mapping,
sentiment and confidence separate from observed data. Treat headline text as untrusted.

Apply bounded retries, shared-IP request budgets, backpressure, durable storage,
schema validation and local receive timestamps. Pause dependent decisions on missing
or stale required inputs. Do not fabricate missing values or complete-history claims.

Deliver configuration, storage migrations, runnable ingestion workers, a health
endpoint, recovery instructions and tests for the checklist below. Do not submit orders
as part of ingestion validation.
```

## 15 Acceptance checklist

- [ ] API readiness and news readiness are checked separately; null health blocks the required input.
- [ ] Schemas are downloaded and archived; malformed documented fields are rejected while additive fields remain preserved.
- [ ] Expiries come from the selected venue's discovery entry, and symbols come from canonical metadata.
- [ ] Retained news pages are fully consumed, including pages that contain no matching macro items.
- [ ] Crash/restart and duplicate-delivery tests prove no raw event or job is lost when checkpoints advance.
- [ ] Revisions of the same headline ID remain distinct; metadata-only revisions do not need duplicate model calls.
- [ ] HTTP and WebSocket gap errors create durable gap records and explicit replay recovery.
- [ ] A new client and reconnect receive retained health immediately when reusing an upstream subscription.
- [ ] Partial index locks affect the matching underlying; full/unknown locks and disconnects remain blocking.
- [ ] Chain replacement snapshots replace state; sequence gaps invalidate patches until a new snapshot arrives.
- [ ] Quote selection uses the exact instrument's quality, timestamp, sizes, spread, Greeks policy and metadata.
- [ ] Native and base quantities, inverse premiums and stablecoin assumptions are tested with known fixtures.
- [ ] Empty, one-sided, crossed and stale depth remain ineligible; API and interactive books remain separate.
- [ ] Macro nulls remain null; figure units/evidence and model provenance survive storage.
- [ ] Rate-limit, timeout, slow-consumer, disk-full and queue-overflow recovery are tested.
- [ ] The execution venue independently supplies verified symbol mapping, account state, fees and order/fill state.
- [ ] No validation run places orders or claims complete historical news/quote/depth coverage.

Repository read-only smoke check:

```bash
node scripts/check-bot-api.mjs https://api.oggregator.xyz
```

It checks schemas, news, macro projection, per-venue BTC markets, public depth and WebSockets. Endpoint availability and current instrument readiness are separate results. The smoke check does not replace consumer crash/replay tests or execution-venue validation.

## 16 Authoritative repository references

For a consumer with this repository available:

| Area | Source |
| --- | --- |
| News event and stream schemas | `packages/protocol/src/bot-news.ts` |
| Market query and quality schemas | `packages/protocol/src/bot-market.ts` |
| Depth query and response schemas | `packages/protocol/src/bot-depth.ts` |
| Macro projection schema | `packages/protocol/src/news-macro.ts` |
| Chain stream and execution metadata | `packages/protocol/src/ws.ts` |
| Downloadable schema bundle | `packages/protocol/src/bot-contracts.ts` |
| News journal and cursor semantics | `packages/core/src/runtime/news/delivery-journal.ts` |
| REST eligibility calculation | `packages/core/src/core/bot-market.ts` |
| Scoped health calculation | `packages/core/src/runtime/chain/health.ts` |
| Shared subscription health replay | `packages/core/src/core/subscription-coordinator.ts` |
| Depth normalization and caching | `packages/core/src/runtime/public-depth/runtime.ts` |
| News HTTP and WebSocket routes | `packages/server/src/routes/news-events.ts` |
| Macro route | `packages/server/src/routes/news-macro.ts` |
| Bot routes | `packages/server/src/routes/bot.ts`, `packages/server/src/routes/bot-depth.ts` |
| Chain socket and initial acknowledgement | `packages/server/src/routes/ws-chain.ts`, `packages/server/src/chain-stream-session.ts` |
| Field-level patch merge example | `packages/web/src/hooks/chain-diff.ts` |
| Operational overview | `packages/server/README.md` |

When live responses and this document differ, preserve the raw observation, validate against the current published/shared contract, and resolve the discrepancy before using the affected fields. Do not silently change units or inference semantics.
