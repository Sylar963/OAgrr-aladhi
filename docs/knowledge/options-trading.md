# Shared options-trading knowledge

Last reviewed: 2026-11-17. Purpose: persistent project context for Roberto and future agents.
This is a selective, source-linked research notebook, not a claim that all books have been
read, a trained model, a validated trading system, or personalized investment advice.

## Start here

1. Read the source ledger and principles below before changing Alpha or Portfolio.
2. Separate **book principle**, **BTC interpretation**, **engineering derivation**, and
   **empirical evidence**. An appealing idea is not a demonstrated edge.
3. Preserve the existing Alpha layout. Put small explanations and comparisons beside the
   existing controls; do not replace the workspace.
4. For a new financial claim, record the exact source, assumptions, costs, invalidation,
   and a test. Verify current exchange rules from official documentation.
5. Update this notebook when reading new sections or collecting evidence. Never promote
   a hypothesis to a validated strategy based on one profitable trade.

## Source and reading ledger

2026-11-17 Easy Mode underlying-move toll: reviewed
[OIC long call](https://prd-web.optionseducation.org/strategies/all-strategies/long-call) and
[Montréal Exchange long put](https://www.m-x.ca/f_publications_en/strategy_long_put_en.pdf).
Engineering derivation within the existing fixed-USD-premium expiry model: buy call BE = K + A,
buy put BE = K − A; midpoint reference BE = K ± M, where M = (B + A)/2.
Crossing the ask therefore adds (A − B)/2 dollars to the required underlying movement,
or 100 × (A − B)/(2S) percentage points relative to the displayed underlying reference S.
This is distinct from toll as a percentage of option midpoint premium. The ask already includes
the toll; never add it again. Use the buy venue's own bid and ask, not a synthetic cross-venue
midpoint. Invalid/missing pairs withhold toll, while a usable ask can still show expiry BE.
The UI previews a single buy separately from the held strategy, with a proportional premium
breakdown and amber chart band between midpoint and ask BEs. Excludes fees, extra slippage,
size and pre-expiry repricing; fixed-USD premium is not an unhedged coin-settlement forecast.
Regression tests reconcile both rights to zero expiry P&L, distinguish percentage denominators,
and cover venue filters, stale/missing/crossed quotes, locked markets and pointer/keyboard preview.
Easy Mode's local **Quote sources** logos select a subset of the workspace's enabled feeds for
bid/ask, delta reference, break-even previews and tolls, without changing feed subscriptions or
chain statistics. An empty or unavailable selection never falls back to excluded venues.
Existing strategy entries retain their venue and premium; new additions at a different venue
or price create separate legs. The quoted toll still uses the buy venue's own two-sided book.
Status: sourced mechanics and engineering arithmetic. No new book chapters or trading edge.

2026-11-17 TradFi activity and pricing consistency: reviewed
[dxFeed Trade](https://docs.dxfeed.com/dxfeed/api/com/dxfeed/event/market/Trade.html),
[dxFeed Quote](https://docs.dxfeed.com/dxfeed/api/com/dxfeed/event/market/Quote.html),
[OIC put/call parity](https://www.optionseducation.org/advancedconcepts/put-call-parity), and
[Cboe SPX specifications](https://www.cboe.com/tradable-products/sp-500/spx-options/spx-specifications).
Volume is the provider trading-day cumulative count; missing day IDs are excluded from session
aggregates, reported zero is preserved, and P/C ratios require complete coverage. OI is a reported
snapshot, not inferred opening flow. USD underlying notional is contracts × multiplier × spot,
not option premium turnover. For matching European contracts, C − P is affine in strike at a
fixed expiry. Engineering diagnostic: interpolate neighboring strikes' call-minus-put quotes,
excluding the target, and report the target-minus-reference midpoint and bid/ask residual range.
Only verified SPXW roots enable this check initially; American/unknown styles have no consistency
residual. K + C − P is explicitly a zero-rate indication, not an independent forward valuation.
The diagnostic requires positive displayed sizes, uncrossed markets, source timestamps within
30 seconds across all compared legs, source ages at most 20 minutes (to accommodate delayed data),
and receipt ages at most two minutes. These are engineering gates, not calibrated trading thresholds.
No independent-reference parity valuation, financing/borrow/fee model, execution guarantee, or
proven edge is claimed. Tests cover target exclusion, unequal strike spacing, incompatible roots,
staleness, temporal mismatch, missing coverage and day rollover. No new book chapters reviewed.

2026-11-17 quote-toll display: reviewed [OIC bid/ask and limit-order execution](https://prd-web.optionseducation.org/news/understanding-the-bid-and-ask-prices-for-options)
and [OIC trade entry and execution](https://prd-web.optionseducation.org/referencelibrary/faq/trade-entry-execution).
Marketable buys generally cross to ask and sells to bid; limit orders can improve price but
may remain unfilled. Engineering derivation for positive non-crossed quotes: M = (B + A)/2,
one-way quoted toll = (A − B)/2, toll % = 100 × (A − B)/(2M). Existing SPREAD uses
100 × (A − B)/M. At B = 2 and A = 2.20 these are 4.76% and 9.52%; the alternative
10% uses bid as denominator. None measures the underlying return needed to recover costs.
The midpoint is a quote reference, not proven fair value or an available fill. Toll excludes
fees, size and extra slippage; currency conversion must use the same reference for both sides.
Expanded call/put tables for crypto and TradFi show the quote-derived toll independently of
venue mark/mid fields, with no toll for missing, nonfinite, nonpositive, crossed or stale
quotes under the existing quote-age policy. An optional cap applies only to the expanded
strike and flags the quoted crossing cost; it neither submits nor enforces an order limit.
There is no default cap or validated acceptable-cost threshold. A wide quote can still admit
a fill inside the spread; walk away when the available fill exceeds the chosen cap.
Tests: `execution-toll.test.ts` covers denominators, buy/sell symmetry, currency-scale
invariance and invalid markets; `ExpandedRow.test.tsx` covers both rights, mirrored column
alignment, crypto/TradFi, cap changes and unavailable quotes. Status: sourced execution
mechanics and engineering arithmetic, not a trading edge. No new book chapters reviewed.

2026-11-10 Alpha context review: [OIC bull call spread](https://www.optionseducation.org/strategies/all-strategies/bull-call-spread-debit-call-spread),
[CME bull spread](https://www.cmegroup.com/education/courses/option-strategies/bull-spread),
and [Cboe portfolio protection](https://www.cboe.com/insights/posts/how-to-protect-your-portfolio-during-market-uncertainty).
Reviewed directional vertical exposure, partial vega offset and put insurance purpose.
These distinctions justify separating automatic strategy fit from optional user scenarios;
they do not establish an edge. The new price-pressure, delivery-range and stress gates are
explicit unvalidated engineering rules. Definitions, assumptions, source freshness and
regressions are recorded in [Alpha market context](../alpha-market-context.md). IV percentile
alone remains insufficient for cheap/rich claims. No additional book chapters were reviewed.

Page numbers below are printed pages unless explicitly called PDF pages. Notes are paraphrases.

| Source | Reviewed material | Status / limits |
| --- | --- | --- |
| Translator scope (2026-11-12, client date) | [OIC net Greek exposure](https://prd-web.optionseducation.org/news/may-office-hours-faqs), credit-spread net Greeks and aggregate gamma across strikes | Scope implementation, not a trading edge. Global options book and single expiry share the same strike breakdown; existing perp/futures positions are excluded explicitly. BTC and ETH cannot be added as one hedge quantity. |
| Expected Move Radar (2026-11-11, client date) | Re-read [Deribit expected-move calculations](https://insights.deribit.com/education/expected-move-calculations-and-visual/), horizon-specific IV, forward reference, symmetric short-horizon approximation and lognormal ranges | Presentation and engineering derivation. Daily cone uses fixed opening 1σ × √(elapsed/session); SPX cash-hour scaling assumes uniform variance. Expiry cone uses selected reference IV, venue forward and calendar time. Neither is a path-containment probability, a calibrated physical forecast or a demonstrated edge. Replay uses recorded closes and withholds current option quotes; no historical option books or touch times are inferred. |
| Expected Move panel (2026-11-10) | [Deribit expected move](https://insights.deribit.com/education/expected-move-calculations-and-visual/), expiry-specific ATM IV, forward/time conventions and normal versus lognormal bands; [Cboe VIX/VIX1D](https://www.cboe.com/insights/posts/what-the-vix-and-vix-1-d-indices-attempt-to-measure-and-how-they-differ/), 30-day target and distinct intraday methodology | Official educational sources reviewed. Daily index scaling and neighboring-strike comparisons are engineering benchmarks, not evidence of pricing inefficiency or a BTC edge. |
| [Sinclair, Volatility Trading](../Volatility+Trading+-+Euan+Sinclair.pdf) | Introduction pp. 1, 3; rich-for-a-reason pp. 15–16; forecasting pp. 32–33, 39–44 (vol cone, implied premium), 47, 52–54 (events); hedging/tails pp. 78, 85, 87–99; money management pp. 101, 109, 118–126; trade evaluation pp. 128–129; psychology pp. 152–154, 156–157, 161–162; examples pp. 168–175; contents | Selective reading. In this file printed page +13 gives the 1-based PDF page. Short-vol passages were added 2026-09-26 from text extraction and spot-checked (pp. 39–43, 97). Estimator details pp. 17–31 and parts of the Kelly derivation were NOT read. |
| [Bennett, Trading Volatility](../Colin_Bennett_Trading_Volatility_Trading_Volatility,_Correlation.pdf) | Contents; introductory/executive material; option trading pp. 10–13, 20, 24, 30; protection pp. 26–28; option structures p. 32; hedging p. 41; term structure pp. 49–50, 138–146; volatility overpricing pp. 84–85; events pp. 124–125; hedging noise pp. 128–135 | Equity-focused historical observations, not BTC findings. Printed page +1 gives PDF page. Extraction failed on PDF pp. 34 and 39; formulas are garbled on PDF pp. 126–127 and 147. Do not infer their text. Variance-swap and exotics chapters were not read. |
| [Casanovas, Opciones financieras, 7th ed.](../Casanovas_Ramón,_Montserrat_Opciones_financieras_7a_ed_Larousse.pdf) | Contents; §5.2.1 pp. 113–116, 118–120 | Reviewed definitions and bull/bear vertical payoffs. PDF and printed pages match in this section. Historical Spanish market/legal material is not current exchange guidance. |
| [Natenberg, Option Volatility & Pricing](../Sheldon_Natenberg_Option_Volatility_&_Pricing_Advanced_Trading_Strategies.pdf) | None | File is **0 bytes**. Needs re-upload. Do not attribute learning to it. |
| Web sources on IV richness (2026-10-02) | [FlashAlpha VRP article](https://flashalpha.com/articles/volatility-risk-premium-api-find-overpriced-iv); vol-cone explainers ([LuxAlgo](https://www.luxalgo.com/library/concept/volatility-cones/), [Amberdata](https://blog.amberdata.io/estimating-future-volatility-ranges-with-volatility-cones), [Montréal Exchange](https://www.m-x.ca/f_publications_en/cone_vol_en.pdf)); DVOL VRP definitions ([Amberdata docs](https://docs.amberdata.io/docs/iv-dvol)); BTC HAR-RV forecasting ([Bouri et al. 2020](https://repository.up.ac.za/bitstream/handle/2263/76318/Bouri_Forecasting_2020.pdf?sequence=1)) | Vendor articles and abstracts, read for framing only. They agree with Sinclair K12–K14; none is evidence of a BTC edge. The HAR-RV paper was not read past its abstract. |
| [PDF_AuctionPricing](../PDF_AuctionPricing.pdf) | File checked, six pages; first four have no extractable text | Not studied. Needs rendering/OCR before substantive attribution. Title/author not verified. |
| Intraday channels and gamma (2026-10-26) | [Schwab KeltnerChannels](https://toslc.thinkorswim.com/center/reference/Tech-Indicators/studies-library/G-L/KeltnerChannels): description and inputs; [TradingView VWAP](https://www.tradingview.com/support/solutions/43000502018-volume-weighted-average-price-vwap/): calculation and anchoring; [OIC Gamma](https://www.optionseducation.org/advancedconcepts/gamma): long/short gamma; [SpotGamma Delta Pressure](https://support.spotgamma.com/hc/en-us/articles/33608084842643-What-is-the-Delta-Pressure-Heatmap): positive/negative dealer-gamma interpretation | Official documentation read alongside the current repository chart shown in Roberto's screenshot. Mechanics are distinct from predictive evidence; subsequent 130/4 and 60/3 price-only studies are recorded below. |
| Channel-study data and costs (2026-10-26) | [Deribit chart API](https://docs.deribit.com/api-reference/market-data/public-get_tradingview_chart_data); [Deribit fees](https://support.deribit.com/hc/en-us/articles/25944746248989-Fees), standard perpetual/futures tier | Public five-minute BTC candles and current 3.5 bps/side standard taker fee. Current fees are a scenario, not reconstructed historical charges; 1 bp/side spread/slippage is assumed. Funding is excluded. |
| Discretionary channel execution venues (2026-10-26, client date) | [Thalex fees](https://support.thalex.com/hc/en-us/articles/7079268315665-What-trading-fees-does-Thalex-charge), Delta 1 tiers; [Bybit fee structure](https://www.bybit.com/en/help-center/article/Trading-Fee-Structure), standard perpetual/futures tier | Roberto uses Thalex or Bybit at market. Published entry-tier taker rates are 5 and 5.5 bps/side respectively; account-specific discounts are unverified. Model 12/13 bps round trip including assumed 1 bp/side spread/slippage. No funding or option-premium P&L. |
| Gamma flip audit (2026-10-27 UTC) | [SpotGamma Gamma Flip](https://support.spotgamma.com/hc/en-us/articles/15413261162387-Gamma-Flip); [OIC Gamma](https://www.optionseducation.org/advancedconcepts/gamma) | Definitions and conditional hedging mechanics checked against the implementation and public live BTC profiles; no evidence of predictive performance. See the audit below. |
| Paradex RFQ and equity APIs (2026-11-08, client date) | Official account, RFQ list/BBO/create/markets and read-only authentication documentation | API mechanics reviewed for Alpha integration; no authenticated live-account validation or RFQ strategy-performance evidence. See integration notes below. |
| Alpha strategy heuristic audit (2026-11-09, client date) | Current context/label/scanner source at `a2953014`; [CME bull spreads](https://www.cmegroup.com/education/courses/option-strategies/bull-spread), [OIC bear call spread](https://www.optionseducation.org/strategies/all-strategies/bear-call-spread-credit-call-spread), [OIC protective put](https://www.optionseducation.org/strategies/all-strategies/protective-put-married-put) | Engineering audit, no trading-rule changes or performance validation. Credit tabs share one direction-blind setup rule; debit headlines are fixed; Protect and Bet share the insurance heuristic. Regime is context, not an input to these setup branches or the main sized-spread status. Missing spot can still permit favorable long calls; unavailable volatility state can still permit favorable credits. Local visual audit: `docs/analysis/alpha-strategy-heuristics.html` and companion Markdown. |

## Alpha dollar premiums and spread versus single option (2026-11-10)

Reading note: locally extracted and reviewed **Bennett pp. 26–28 and 32** (PDF pages
27–29 and 33); re-read **Sinclair pp. 39–43** (PDF pages 52–56). No additional Sinclair
estimator chapters were reviewed. Official [OIC bull call spread](https://www.optionseducation.org/strategies/all-strategies/bull-call-spread-debit-call-spread)
and [Schwab long call versus bull call spread](https://www.schwab.com/learn/story/option-strategy-spotlight-long-call-vs-bull-call-spread)
were checked for payoff and exposure mechanics, not performance evidence.

| Principle | Application and limit |
| --- | --- |
| Sinclair pp. 39–41: compare implied volatility with a distribution of realized volatility at the same holding horizon. A point forecast alone hides the range. | Keep the existing matched-horizon reference and historical delivery band. An 80% IV can be below a 100% RV estimate. Own-IV percentile is not a richness test. The derived delivery band is an engineering adaptation, not a book formula or confidence interval. |
| Sinclair pp. 41–43: option insurance normally commands a premium; account for its usual size before calling a price unusually rich. | Show IV minus matched RV estimate separately from excess above the usual premium. The existing 7D/30D historical baseline is explicitly a tenor proxy, not the selected venue/strike/expiry's proven premium. Missing baseline remains unknown. |
| Bennett pp. 26–28: selling an OTM put reduces cost but forfeits protection below that strike. His approximate one-third funding rule concerns equity put protection. | Display actual net cost saving and sold-wing proceeds at bid, after fees. Do not impose one-third as a BTC threshold or treat a cheap put spread as full crash insurance. |
| Bennett p. 32: a call spread exchanges some upside for lower entry cost; the short strike can reflect a target. | Show single-option cost, vertical debit, cash saving, cap strike and the expiry price where the outright overtakes the spread. No automatic target is inferred. |

Engineering derivation in `web/features/alpha/premium-comparison.ts`: for quantity q,
known entry fees f and reserve r, net entry cash N = q(sell bid − buy ask) − f − r.
At a flat matched-horizon volatility estimate and each leg's venue forward, B and S denote
q times each leg's Black-76 value (zero discounting). **Spread dollar advantage = N + B − S**,
which is net credit minus reference liability for a credit, or reference asset value minus
all-in debit for a debit. This is a price comparison under a lognormal reference at the
current forward, not a directional physical expected return. A cheap long leg need not
make a cheap vertical; a rich short leg need not make a rich credit after the hedge cost.

For a debit, single-option all-in cost O uses that same long option's ask, standalone fee
and the same reserve. Spread all-in debit D includes the venue's existing combo fee
assumption. Savings = O − D. If savings are positive, equal expiry P&L occurs at
short strike + savings/q for calls or short strike − savings/q for puts. Beyond that level
in the favorable direction, the single option pays more. A negative put crossover lies
outside nonnegative settlement prices; it does not imply a reachable crossing.
For credit comparisons the same-direction outright is a put against a call credit, or a
call against a put credit, at the short strike; these are **different payoffs**, not a
parity replacement or an automatic preference.

The new comparison withholds dollar signals for cross-venue and inverse-settled pairs,
missing/stale quotes or fees, a stale/wrong-asset/wrong-expiry RV reference, or an unsupported
horizon. It does not silently use marks or zero costs. Existing inverse routing economics
remain under their previous forward-hedge assumptions. Display colors describe separate
price conditions; no overall green trade approval is inferred. The primary debit color requires
both a cheap long leg and positive net spread advantage. A credit can turn green only when
both dollar checks are positive, excess above the usual premium exceeds the display band,
and acceleration/backwardation measurements are available and unflagged. Missing usual-premium
or stress history leaves this combined credit price check amber, never green. A one-cent dollar tolerance
and the existing ±2-vol-point display band are unvalidated engineering choices.

UI: one vertical scroll area owns the context, optional panels and trade workspace.
Account balances, volatility details, scenario lab/journal and cost breakdown start collapsed.
The former directional verdict prose/table is no longer rendered; existing server/API
assessments remain for compatibility. Preserve all Alpha tabs, builder controls and scanners.

Required tests: both rights and credit/debit cash signs; actual quantity/fees/reserve;
debit-versus-outright expiry crossover identity; rich short with poor net spread price;
cheap long with poor net spread price; invalid/stale/mismatched references and quotes;
unknown baseline; and scroll reachability with expanded optional panels on desktop/mobile.
Status: **reading notes and engineering derivations; no validated BTC edge**. Event/jump
models, smile-aware forecasts, realized fill costs and chronological holdout validation
remain necessary before interpreting positive reference differences as tradable returns.

## Paradex RFQ and current-equity integration (2026-11-08, client date)

Official API review, not strategy research: [RFQ list](https://docs.paradex.trade/api/prod/rfqs/rfq-list),
[RFQ BBO](https://docs.paradex.trade/api/prod/rfqs/rfq-bbo),
[account](https://docs.paradex.trade/api/prod/account/get),
[authentication](https://docs.paradex.trade/api/general-information/api-authentication),
[RFQ create](https://docs.paradex.trade/api/prod/rfqs/rfq-create),
and [RFQ markets](https://docs.paradex.trade/api/prod/rfqs/rfq-markets).

- `GET /rfqs` is account-scoped request metadata, not a public chain or maker quote stream.
  Continue its cursor even on an empty account page. `GET /rfqs/{id}/bbo` supplies the
  strategy bid/ask and quantities; absent/closed/inaccessible quotes remain unavailable.
- Signed net strategy prices can be negative or zero. Do not apply outright option-price
  positivity checks or screen formatters that turn zero into a missing quote. Keep RFQ
  structure prices out of outright leg rankings and do not reconstruct an executable combo
  by adding independent leg indications. Display quantity and leg ratios from the request.
- Current equity is `account_value` (including unrealized P&L), not `total_collateral`,
  open-leg P&L, or the last daily history close. Free collateral is a separate venue field.
  USDC is displayed at 1:1 USD, without a live depeg adjustment.
- Alpha displays current Paradex equity separately from the manual planning input. Copying
  equity into the spread plan is an explicit action and does not approve margin or keep the
  manual input synchronized across accounts or venues.
- Alpha's account selector also exposes Thalex (2026-11-09 implementation review). It uses
  the existing current account-summary mapping: indexed cash plus unrealised and session-
  realised P&L, with free/initial margin separate. Display the response's Mainnet/Testnet
  environment. Unknown nonzero cash prices prevent copying incomplete equity. Switching
  the selected account must not silently replace the spread plan's equity.
- RFQ mode reads already-open requests. A read-only JWT cannot create or execute RFQs.
  Creating an RFQ is asynchronous and may reserve collateral; the queued `request_id` is not
  the accepted venue `rfq_id`. A trading-vault implementation must check venue availability,
  eligible markets, block minimums and both quantity grids, then correlate private `rfq`
  WebSocket RESULT events before reading BBO or submitting an execution.
- These changes add quote visibility, not a calibrated RFQ strategy score or proven edge.
  Regression checks cover empty cursor pages, signed/zero prices, unavailable and expired
  quotes, rejected auth, current equity versus collateral, and per-account route arguments.

## Gamma flip audit (2026-10-27 UTC)

Sources reviewed: [SpotGamma Gamma Flip](https://support.spotgamma.com/hc/en-us/articles/15413261162387-Gamma-Flip)
and [OIC Gamma](https://www.optionseducation.org/advancedconcepts/gamma). They describe
estimated aggregate gamma sign changes and long/short option gamma; neither validates our
dealer inventory assumptions or a BTC trading edge.

Engineering findings: walls select individual signed-GEX strikes at current spot. FLIP instead
interpolates the nearest sign reversal of the aggregate repriced profile. There is no invariant
that it must fall between those strikes, and ATR boundaries are independent of both. A public
local API check at 2026-10-27 00:43 UTC found the BTC 2026-11-06 profile negative at spot
(about -$4.01M per 1% move), negative at +19.5% (-$0.0745M), and positive at +20%
(+$0.3480M). The resulting flip near $95,900 was outside walls near $77,000/$82,000.
This confirms a model crossing, not actual dealer positioning or an intraday price target.

Corrections: the single-expiry GEX view now uses index price before forward, consistent with
core enrichment and the all-expiry view. Previously its dollar flip inherited the expiry basis.
The shared core/browser crossing logic now requires positive and negative observations:
a same-sign touch of zero or zero tail alone is not a flip. Exact zeros bracketed by opposite
signs remain eligible. Regression cases also preserve valid crossings outside the walls and
positive-at-spot profiles whose nearest crossing is above spot. No zero-tail false flip was
observed in the live BTC snapshot; that defect was reproduced with deterministic fixtures.

Limits remain: inferred inventory, fixed per-strike IV and positions, a 0.5% grid over ±20%,
and a one-hour minimum time to expiry. The profile may have multiple crossings or none;
linear interpolation does not establish dollar-level precision. A distant flip is regime
context under those assumptions, not a requirement for price to visit it. The chart tooltip
now states that the flip can lie outside gamma walls and the ATR channel.

## Intraday channel research (2026-10-26)

Status: **engineering diagnosis with exploratory price-only results below; gamma filters
remain untested**. Roberto wants intraday boundary
interactions that can be evaluated as entries. A remote positioning level can still provide
context, but its distance is not an estimate of the next intraday price excursion.

Implementation findings (`packages/web/src/features/gex/gex-wall-history.ts`,
`gex-wall-utils.ts`, `GexBandsChart.tsx`, and server `gex-wall-history-service.ts`):

- Current upper = EMA(close) + EMA(callWall - close), lower = EMA(close) -
  EMA(close - putWall), with identical EMA coefficients. With identical observation times
  and compatible seeds, linearity makes these exactly EMA(callWall) and EMA(putWall).
  Earlier price warmup introduces an initial offset that decays during continuous wall
  coverage; missing samples also break the exact identity. Neither creates an ATR width.
- Length is 130 chart candles. The default 30D view uses hourly candles; 1D/3D views use
  five-minute candles. Changing the visible window therefore changes the smoothing horizon.
  Historical walls are all-expiry/all-venue snapshots sampled every 15 minutes.
- Selection takes the largest positive signed GEX above spot and most negative below spot.
  A crossed strike can cease to qualify. Persist the original level through a setup if its
  break/retest is being evaluated. Signed net GEX alone does not identify call vs put OI.
- The lower selector's negative gamma is not evidence of buying support. OIC distinguishes
  long vs short option positions as the source of gamma sign. Under delta hedging, negative
  dealer gamma can amplify a decline (SpotGamma's documented interpretation). Our dealer
  inventory is inferred from flow plus an assumed legacy-OI sign; flow attribution is not
  proof of dealer identity or a probability that a level holds.

Proposed first experiment: keep actual gamma levels as reference levels and add a conventional
volatility channel for entries. Roberto specified length 130 and multiplier 4 on 2026-10-26,
replacing the initial 20/2 proposal. On completed five-minute candles, let M = EMA130(close),
A = Wilder ATR130, U = M + 4A, and L = M - 4A. Both lengths are taken as 130; no 20-period
variant is tested. These are user-selected hypotheses, not optimized parameters. Schwab
documents ATR-based channel construction and different trend
versus range interpretations. Alternatives are a session VWAP with volume-weighted price
dispersion bands (declare the crypto venue and session anchor), or nearby meaningful gamma
clusters by expiry. A missing nearby cluster means no local gamma level; do not move a remote
wall inward and continue calling it an observed wall.

Candidate rebound rule: use the band fixed at the previous close, require the next candle
to trade below L and close back inside [L, U], then evaluate an entry at the next executable
quote. Freeze the setup's band, swing low, and target at confirmation. Test a stop below that
low with a prespecified volatility buffer, a target at M, and a fixed intraday timeout.
Rearm only after a prespecified reset; repeated touches in one excursion are not independent
setups. Positive estimated dealer gamma and a non-trending price state are candidate filters,
not guarantees. Negative/uncertain gamma or a continuing downside break should not produce
an automatic rebound buy. Breakout and retest entries require a separate directional rule.

Validation requirements before presenting actionable signals:

1. Compare identical channel rules with and without gamma filters on chronological holdouts.
   Evaluate fees, bid/ask spread, slippage, funding when applicable, drawdown, and net expectancy;
   count independent setups rather than maximizing touches. Keep a small prespecified
   parameter set and report all tested variants, including failures.
2. Use only information actually available at the event time. Current chart alignment takes
   snapshots before a candle's close, which is unsuitable for attributing an earlier wick
   touch to that snapshot. The recorder labels samples by slot start although acquisition
   happens later. Capture actual observation/availability times for signal research.
3. Archive per-expiry profiles, signed exposure, attribution, and freshness if testing those
   filters. Existing three-level wall snapshots cannot reconstruct those historical states.
   Do not backfill past signals using today's chain or claim an options P&L from underlying
   moves alone; an options implementation also needs contemporaneous executable premiums.

The initial documentation review did not measure performance. The follow-up study below
does not establish that gamma adds predictive value beyond a conventional volatility channel.

### Gamma interpretation correction and channel measurements

Roberto correctly identified that negative dealer gamma can reinforce a move. It can
reinforce either a rally or a decline; it is not intrinsically bearish. A negative strike
below spot is one contribution, not the total regime. The existing net-at-spot calculation
already uses the repriced profile's zero-move point for the selected venues and expiries.
The UI now calls the selected levels positive gamma above and negative gamma below, labels
net exposure as estimated, shows a missing regime as unknown, and avoids calling zero
gamma long gamma. The legacy API field names remain for snapshot compatibility. The lower
zone's tooltip describes possible downside amplification rather than buying support.

Reproducible study: [method and results](../../scripts/research/intraday-channel/README.md).
Both EMA and Wilder ATR use 130 bars with multiplier 4; Roberto subsequently requested
60 bars with multiplier 3. No 20-bar run. Same 51,840 five-minute BTC-PERPETUAL candles,
2026-04-29 through 2026-10-26 00:00 UTC exclusive, with five additional warmup days and no gaps.
Long reclaim of the previous candle's lower band, next-open entry, frozen middle target,
stop 0.5 ATR below the signal low, 60-minute timeout, one position, and rearm after a
subsequent flat-state close reaches the middle. These exit assumptions were not optimized.

| Final 60 days | 130 / 4 | 60 / 3 |
| --- | ---: | ---: |
| Days with lower / upper touches | 49 / 53 | 58 / 58 |
| Long-reclaim trades | 80 | 134 |
| Mean gross return, bps/trade | -1.08 | -2.21 |
| Mean after assumed 9 bps round-trip costs | -10.08 | -11.21 |
| Win rate after assumed costs | 38.75% | 31.34% |

All 180 days: 246 trades at -10.79 bps cost-adjusted for 130/4; 434 trades at -11.40 bps
for 60/3. These price-return results exclude funding and are not actual fills or options
P&L. Both configurations produce intraday touches; the specific unfiltered rebound rule
was negative even before costs. Gamma and trend filters were not tested. The 60/3 choice
followed review of 130/4 results, so the last 60 days are now comparison data, not an
untouched holdout. Neither continuation profitability nor an inverse-strategy edge follows
from the rebound losses. Validate further choices on fresh data.

### Live discretionary plot and V/equal-level research

The requested ATR plot is implemented in GEX → Bands, defaulting to 60/3 with editable
shared EMA/ATR length and multiplier, a 130/4 preset, optional live gamma levels, and the
old gamma-history mode preserved. The default three-day view uses five-minute candles;
the note states the interval for each longer view. Boundaries use only the previous close,
so the current candle cannot redraw its own boundary. Missing intervals reset warmup.
GEX history is not needed for the ATR chart. Plot/controls tests and the repository gate
passed; the production frontend was built and the local backend service restarted.

Roberto's discretionary thesis: V-shaped return into the boundary for longs, mirrored
rejection for shorts, or equal lows/highs around the corresponding outer boundary. The
[pattern-study method](../../scripts/research/intraday-channel/README.md) fixes numeric
definitions and reports all 32 variants (60/3 and 130/4, V/equal, long/short, middle/opposite
targets, 60/240-minute timeouts). Pivot confirmation is causal; entries use next-bar opens;
stop/target ambiguity charges the stop. No gamma/trend filter was tested.

Select the best three on Apr 29–Aug 26, minimum 30 trades, before fetching Jan 1–Apr 28
as an unseen earlier-period robustness check. All three were negative after the original
9 bp scenario there. The earlier period is not chronological forward validation. Recent
Aug 27–Oct 25 data were already inspected. Intervals are not adjusted for searching 32 variants.

After Roberto specified Thalex/Bybit market execution, apply the official standard-tier
perpetual fee scenarios of 12/13 bps round trip. No eligible fitting variant is positive.
Only 130/4 equal-high shorts targeting the frozen opposite boundary with a four-hour limit
are positive in the recent period under the Thalex scenario: 33 trades, +12.47 bps gross,
**+0.47 bps after assumed Thalex costs** (-0.53 under Bybit). Its fitting period had 69 trades
at -10.20/-11.20 bps. The recent Thalex 95% interval is about [-12.13, +13.24] bps. This is
exploratory, not a demonstrated edge. It was not among the three frozen earlier-period
candidates. Price paths remain Deribit reference candles, not historical executable
Thalex/Bybit quotes. Funding, real slippage, sizing and option premiums remain unmodeled.
No result establishes profitability or disproves the user's full discretionary process.

## Principles we carry into the product

| ID | Book principle and source | BTC interpretation / product rule |
| --- | --- | --- |
| K1 | Sinclair p. 3 treats opportunity selection, bankroll/risk management, and psychology as complementary tasks. | An opportunity row needs price/cost evidence, actual-sized risk, and a review plan. None substitutes for the others. |
| K2 | Sinclair p. 101: sizing can spoil good trades; money management does not create an edge in a bad strategy. | A trade fitting a 1% example budget is **not** a buy/sell recommendation. Show budget fit and model EV separately. |
| K3 | Sinclair pp. 32–33 distinguishes measured historical volatility from forecasting future volatility, especially after unusual events. | IV minus trailing RV is descriptive context. Match forecast horizon to expiry; do not treat past 30D RV as a reliable next-four-day forecast. |
| K4 | Sinclair p. 40 discusses short-window sampling uncertainty and overlapping observations. | Backtests must avoid overstated sample counts and look-ahead. Overlapping expiry outcomes are not independent bets. |
| K5 | Sinclair pp. 88–89: discrete hedging makes results path-dependent; timing matters even at the same realized volatility. | An expiry payoff picture is not a liquidation guarantee or a hedge P&L forecast. Distinguish terminal payoff, mark-to-market, and margin paths. |
| K6 | Sinclair pp. 128–129 emphasizes review and attribution of results net of costs, not just total P&L. | Journal the thesis, quoted vs filled price, fees, entry/exit time, realized outcome, and why the trade worked or failed. |
| K7 | Sinclair pp. 153–154, 161–162 discusses overconfidence, confirmation, hindsight, and anchoring. | Intelligence/confidence is not evidence. Write forecasts before looking for confirming prices, preserve losing evidence, and do not raise size to recover losses. |
| K8 | Bennett pp. 10–13: strategy, strike, expiry, direction, volatility, and liquidity interact. | “Buy” versus “sell” is not the first question. Start with a market thesis, horizon, affordable loss, and executable venue quotes. |
| K9 | Bennett p. 32: selling a farther call can reduce a long call's cost while giving up part of the upside. | A debit spread is cheaper than its outright long leg, not free. Compare capped payoff with the expected move and full execution cost. |
| K10 | Bennett pp. 84–85 discusses risk exposure and structural demand behind equity volatility premia, and cautions against extrapolating historical profitability. | Selling premium can be compensation for unpleasant risks. Test BTC-specific data; never import an equity VRP claim as a BTC guarantee. |
| K12 | Sinclair pp. 87, 95–96: a hedged short straddle earns roughly vega × (implied − realized), and only on average. | Judge a straddle on IV versus a realized forecast over the **same horizon** as its expiry, using the IV implied by the executable bid credit after fees, not mark IV. |
| K13 | Sinclair pp. 41–43: implied usually exceeds forecast because it carries an insurance premium. That premium alone is not a good enough reason to sell. | Subtract the usual implied-minus-subsequent-realized spread before calling IV rich. With too little history, that baseline is unknown, not zero. |
| K14 | Sinclair pp. 39–41: a vol cone gives the realized range per horizon. Selling IV in the 90th percentile of the cone is a sensible plan; selling because one point forecast is lower is not. | Rank IV within BTC's historical realized vols for the same window. Below the median is cheap. The gate uses p75 (our choice, not the book's 90th). |
| K15 | Sinclair pp. 15–16, 175; Bennett pp. 30, 138–139: rich vol can be rich for a reason, and inverted term structure marks turbulent regimes. | Backwardation, a spot breakout, or accelerating realized vol downgrade a rich straddle to watch. They are not auto-sells. |
| K16 | Sinclair pp. 78, 85, 92–93, 152: the path can lose even when the vol call is right; jumps defeat hedging; short vol looks like slight positive expectancy with extreme downside. | Short straddles have unbounded loss. Show a stress scenario and size to it. Never present stress loss as a maximum. |
| K17 | Sinclair p. 97: short-straddle P&L concentrates near the strike, an argument for strangles. | Keep strangles and wings as the next research item. Do not treat the ATM straddle as the only short-vol expression. |
| K18 | Sinclair pp. 109, 118–126: full Kelly has about a 1/3 chance of halving before doubling. Understate edge and size below full Kelly. | Size from a user-set stress budget, capped by top-of-book. A fitted size is not a recommendation to trade. |
| K11 | Casanovas pp. 113–120 defines vertical/calendar/diagonal spreads and bullish/bearish structures. | “Spread” does not mean cross-venue. A same-expiry vertical uses different strikes of the same right and underlying; use both legs on one venue for the current Alpha comparison. |

## Credit versus debit: payoff map

The following is an engineering derivation for equal-size, same-expiry, linear cash-settled
European verticals. It is not a prediction. Let lower strike be L, higher strike H, W=H−L,
q be quantity in underlying units, C be positive gross credit, D positive gross debit,
and F include entry fees plus the explicitly entered extra-cost reserve (all cash amounts
are for q, not per contract). Actual settlement/closing costs can differ from that reserve.

| Structure | Legs | Direction at expiry | Maximum expiry profit | Maximum expiry loss | Breakeven |
| --- | --- | --- | --- | --- | --- |
| Call credit | Sell L call, buy H call | Bearish | C−F | qW−C+F | L+(C−F)/q |
| Put credit | Sell H put, buy L put | Bullish | C−F | qW−C+F | H−(C−F)/q |
| Call debit | Buy L call, sell H call | Bullish | qW−D−F | D+F | L+(D+F)/q |
| Put debit | Buy H put, sell L put | Bearish | qW−D−F | D+F | H−(D+F)/q |

The entry should have a positive possible payoff after estimated costs; missing fees are
unknown, not zero. Bounds assume the equal-size legs are both filled and retained together.
They exclude exchange default, collateral depeg, forced liquidation, unmatched execution,
and costs exceeding the reserve. Inverse-settled contracts use the hedged model below.

### Inverse (coin-settled) verticals: forward-hedged USD model

Engineering derivation, added 2026-10-07. Not a reviewed book passage. Deribit and OKX BTC
options quote premium in BTC and settle in BTC: a call pays (S_T − K)⁺ / S_T BTC per unit. The
normalized `bidUsd`/`askUsd`/fees are BTC amounts × that expiry's venue forward F
(`underlyingPriceUsd`). Let n = net BTC premium after entry fees (positive for credit).

- **Assumption:** n is hedged with the same-expiry future at F, and the BTC settlement is
  converted at the delivery price S_T. USD terminal P&L is then n·F − (net intrinsic in USD),
  identical to the linear table above. Bounds, breakeven, and expiry scenarios are unchanged.
- **Unhedged, P&L changes:** holding n BTC adds a delta of n. A call credit kept in BTC has a
  bounded loss (qW − H·n at S_T = H) but no upper bound on profit. A debit paid from BTC has an
  unbounded USD opportunity loss as BTC rises. The scanner shows n (`basePremium`) and the
  10%-move sensitivity, and does not rank the unhedged variant.
- Same-venue only. Cross-venue routes keep inverse legs excluded, because the hedge and the
  other leg would sit on different venues. Mixed inverse/linear legs are rejected.
- The hedge's own fees and spread, delivery fees, and BTC-margin liquidation paths are not
  modeled. They belong in the reserve or the venue's margin check.

Required test invariants: inverse and linear twins have equal USD bounds; `basePremium` =
(gross − entry fee) / F with the sign of the structure; a missing F rejects the pair.

Required test invariants:

- P&L at breakeven is approximately zero.
- Terminal P&L never exceeds the stated profit/loss bounds under the stated assumptions.
- Maximum profit + maximum loss = q × strike width.
- Credit/debit reversals cross different sides of the market. Do not negate a credit EV
  to obtain the executable debit EV.
- Test non-unit size, fees, minimum quantity, both leg increments, displayed size, expiry,
  timestamps, absent fields, settlement, and venue identity.
- Do not rank a cross-venue synthetic as an executable same-venue opportunity.

## Mixed-expiry books: risk windows (Portfolio payoff facts)

Engineering derivation, not a reviewed book passage. Casanovas §5.2.1 defines calendars and
diagonals but was not read for their risk bounds. Code: `packages/core/src/portfolio/expiry-structure.ts`.

The plotted expiry curve settles every leg at intrinsic at one common spot. That is a terminal
payoff only when all legs share an expiry. With staggered expiries, spot keeps moving after an
earlier leg settles, so the common-spot low can understate risk. Reference book: +1 Oct 16 87k
call, −1 Oct 30 85k call. Its common-spot low is −$18.05, yet after Oct 16 the short call is
naked and the loss is unbounded.

Let E1 < … < En be the future expiries. Window i runs from E(i−1) (or now) to Ei. Its live
legs are those expiring at or after Ei. P&L is against entry price and excludes realized P&L.

- `netCallSize` = signed size of the live calls. If it is negative, loss is unbounded as spot
  rises inside the window, whatever the earlier legs settled at. Each earlier settlement is a
  fixed amount, while the live calls' value at Ei grows with slope `netCallSize` as S → ∞
  (Black-76 call delta → 1). Every later window is then unbounded too, even if its own live
  calls are net long, because the uncapped settlement is part of its cumulative P&L.
- Worst loss of a bounded window: P&L at Ei over spots 0…3× spot plus every strike. Legs that
  expire at or before Ei settle at intrinsic, and later legs are priced with Black-76 at current
  IV. Earlier settlements use the same spot (single-path assumption). A path that settles an
  earlier leg at a different spot can lose more.
- Book `maxLossUsd` for mixed expiries is null if any window is unbounded. Otherwise it is the
  worst window loss. Same-expiry books keep the common-spot curve low.
- Payoff of each window, on the same single-path P&L at Ei: `bestProfitUsd` is the grid
  maximum. It is null when the live calls are net long (profit uncapped on a rally), and it then
  stays null for later windows by the mirror of the loss rule. `breakevenSpotsUsd` are the sign
  changes on the grid, refined by bisection to about $1, and followed past the grid while the
  single-path slope (sum of all call sizes) points back toward zero. No single-path slope is
  published: on the reference book it is 0 while window 2 is unbounded, so `netCallSize`
  stays the slope signal. Reference window 2: breakeven 85,000 + 1,981.95 = 86,981.95, best
  profit 1,981.95 at or below 85k. `evaluate_structure` passes the proposed legs' fees as a
  P&L offset, so its windows and breakevens are after fees; held-book windows have none.

Required test invariants:

- Reference book: the window ending Oct 30 is unbounded and `maxLossUsd` is null.
- Same-expiry vertical: max loss unchanged (−debit).
- Put diagonal (−1 Oct 16 84k put at 2,500, +1 Oct 30 80k put at 1,500): worst loss is
  credit − strike gap = −3,000, at S = 0.
- A longer-dated long call at least as large as a shorter-dated short call covers it. A
  smaller one does not, and the window after the short settles stays unbounded.
- Same-expiry bull call spread: breakeven = lower strike + debit, best profit = width − debit.
  Long straddle: breakevens K ± debit, `bestProfitUsd` null.
- Repair packages (`structure_search` on an unbounded or over-budget book): closing every held
  leg locks the entry-relative P&L, Σ(exit − entry) × size − fees. On the reference book that is
  bid(Oct 16 87k) − 1,050 + 3,031.95 − ask(Oct 30 85k) − fees, which beats buying back the short
  alone (that still risks the long's 1,050). A close-book + debit view package's worst loss is the
  locked P&L minus the view's debit and fees.

Limits: constant IV, European exercise, no fees, margin, or liquidation paths. A covered window
is a mark-to-model statement at the short's expiry. It does not promise that the remaining long
keeps its value afterwards (K5).

## Open P&L attribution (Vol repricing matrix)

Engineering derivation for K6, not a book formula. Each leg with an entry anchor is revalued
with Black-76 in a fixed order: spot (entry underlying → today's forward, at entry IV and
entry time), then time (entry → now), then IV (entry → live IV). Other is the remainder:
venue mark and fill prices versus the model, fees inside average fill prices, multi-fill
averaging, and today's forward basis. The order matters; cross effects such as vanna land in
the later step. Venue anchors come from opening fills (LIFO, amount-weighted IV, spot and
time; spot is the 1m close of the fill minute). Legs without covering fill history, and
paper/manual legs, are shown as unattributed rather than estimated. The yellow "Now" square
sits at the fitted ATM/skew drift since entry, so its value is the vol part only. A large
open P&L next to a small vol part means spot and time made the P&L, not IV.

## Greek profile across spot ("Where does my risk live?" curve view)

Engineering derivation, not a book formula. The translator defaults to Global book: all
option strikes and expiries for the selected portfolio source and underlying. Single expiry
preserves the date filter. Curve and By strike are display choices inside either scope;
selecting a strike inspects its contribution without changing the total or hedge estimate.
Existing perp/futures hedges are excluded from this options-only translation. Mixed BTC/ETH
books must select an underlying before displaying a total or hedge quantity. Switching source
or underlying resets cached marks and scope state.

The curve view reprices the scoped legs with Black-76 on a spot grid, using spot as the
forward (r = 0). The grid spans the strikes and spot, padded by about 2.5σ√T (10–60% of spot). Each leg keeps its live IV at
every price, which is a **sticky-strike** assumption: no smile dynamics and no spot–vol
correlation. Lines are now, halfway to the nearest expiry, and one day before that expiry,
all at today's IV. Each leg uses its own remaining life at the common projection time;
horizons stay before the first settlement. They show gamma and theta peaking at the strike
as time passes, not a forecast. Units match the per-strike rows: delta in underlying units, gamma as delta change per 1% spot,
vega in $ per vol point, theta in $ per day, vanna in delta per vol point. Vol convexity
plots P&L against a parallel IV shift (±20 points). It compares full repricing with the
vega-only line, and the gap between them is volga. At spot, the model Greeks can differ a
little from the venue Greeks behind the strike bars, because of forward basis and venue
models. The bars are kept as the "By strike" view, which nets each strike across the
scoped expiries and shows its share. IV checkpoints retain expiry labels in Global book.
Regression coverage checks full-book/expiry hedge totals, strike selection independence,
closed-expiry fallback, mixed-asset blocking, and mixed-tenor repricing/horizon ordering.

## Short ATM straddle: model and gates (Sell Straddle tab)

Engineering derivation, per 1 underlying unit, same venue, same strike K and expiry, linear
cash-settled European options. Net credit N = call bid + put bid − taker fees at the bids.
Terminal P&L = N − |S_T − K|. Breakevens are K ± N. Loss is unbounded on the upside and
reaches K − N on the downside.

`packages/server/src/alpha-straddle-scanner.ts` (route `/api/alpha/straddle-scanner`) evaluates
the listed strike nearest the venue forward for each venue and expiry in the DTE window:

- **Sell IV:** the Black-76 vol at which the straddle is worth N (bids, after fees).
- **Forecast (v1):** 7D realized variance decays toward realized variance over up to 180D,
  with a 14-day half-life, averaged over the option's life. The half-life is an unfitted
  assumption, and the model has no events or jumps.
- **Hurdle:** the maximum of the forecast and realized vol over the last DTE days.
- **Cheap (do not sell):** sell IV ≤ hurdle, OR net credit ≤ Black-76 value at the forecast,
  OR sell IV below the median of the same-horizon vol cone (K12–K14).
- **Watch:** below cone p75; excess over the usual premium ≤ 0 or unknown (7D ATM IV history
  for DTE ≤ 14, 30D otherwise; needs 4 independent windows); backwardation; spot breakout;
  7D RV > 1.25 × 30D RV; under 2 DTE; or size below the venue minimum (K15).
- **Usual premium source:** the venue's own constant-maturity ATM IV history
  (`venue_iv_history_points`, hourly since 2026-09-26, built only from that venue's quotes and
  only when its expiries bracket the tenor) once it has 4 independent windows. Until then the
  cross-venue history (`iv_history_points`; 30D seeded from Deribit DVOL) is used, and the
  response marks `premiumBaseline.source` as `venue` or `blended`. Venue IVs differ by a few
  points, so a blended baseline can make one venue look rich or cheap for a structural reason.
  Realized vol in both baselines comes from Deribit BTC-PERPETUAL daily closes (08:00 UTC).
- **Sizing:** quantity whose loss at ±kσ (default 3σ at the higher of sell IV and hurdle)
  fits equity × stress budget %, capped by min(call bid size, put bid size).
- **Ranking:** verdict, then model edge ÷ stress loss.

The 1.25, p75, 14-day, and 2-DTE thresholds are our choices. They are not sourced rules and
are untested on BTC. The existing walk-forward evaluator (`short-straddle-evaluator.ts`)
records ATM ~7D straddles sold at bids and bought back at asks after fees. The tab shows it
as evidence, which remains inconclusive until the per-horizon confidence interval excludes
zero. On 2026-09-26 the live scan rated every BTC straddle "cheap": sell IV was 31–34%
against a forecast of about 37%, with 30D IV at p7.

## Long ATM straddle: model and gates (Buy Straddle tab)

Engineering derivation, mirroring the Sell Straddle tab. Net debit D = call ask + put ask + taker
fees at the asks. Terminal P&L = |S_T − K| − D. Breakevens K ± D. Loss is capped at D.

`packages/server/src/alpha-long-straddle-scanner.ts` (route `/api/alpha/long-straddle-scanner`)
uses the same ATM selection, chains, and forecast model as the sell scanner:

- **Buy IV:** the Black-76 vol at which the straddle is worth D.
- **Forecast:** the shared weekend-adjusted forecast (`forecastVolUntil`, see "Weekend
  variance weight" below), the same one the Sell Straddle tab uses. The card also shows the
  calendar-time forecast and the weekend share of the remaining life.
- **Expensive (do not buy):** buy IV ≥ forecast, OR buy IV at or above the cone median.
- **Watch:** forecast − buy IV < 2 pts (fair band); cone above p25; buy IV more than 5 pts below
  min(RV7, RV30) (the −40% case below); backwardation; under 2 DTE; size below venue minimum.
- **Sizing:** quantity whose debit fits equity × max-loss budget %, capped by min(ask sizes).
- **Ranking:** verdict, then model edge (value at forecast − D) ÷ D.

The fair band, p25 and 2-DTE thresholds are our choices. The reconstruction found **no
evidence** that IV below this forecast predicts profitable long straddles (see below). A green
row is a price check that needs a move thesis. On 2026-10-02 (Friday night) the live scan had no
buy candidates: 1–6 DTE were watch (IV far below realized) and 13+ DTE were expensive (cone > p50).

## Short iron fly: model and gates (Iron Fly tab)

Engineering derivation, per 1 underlying unit, same venue and expiry, linear European options.
Sell the call and put at the ATM strike K (listed strike nearest the venue forward) at the bids,
buy the K+W call and K−W put at the asks. Net credit C = body bids − wing asks − taker fees on
all four legs. Terminal P&L = C − min(|S_T − K|, W). Breakevens K ± C; max loss W − C.
Wings W are the listed symmetric widths nearest 1/2/3/5% of the forward.

`packages/server/src/alpha-iron-fly-scanner.ts` (route `/api/alpha/iron-fly-scanner`) scores
**today's** credit against past settlement locations, not against past option prices:

- **Windows:** for each past week, the window starts at the same UTC hour of the week as now and
  ends at the same hour of the week as the expiry (so a Friday 16:00 scan of a Sunday 08:00
  expiry uses past Fri 16:00 → Sun 08:00 moves). Prices are hourly BTC-PERPETUAL closes; the
  settlement is proxied by the close at the expiry hour, not the venue's index average. Each
  window's ratio is applied to today's forward. Weekend variance is therefore in the sample
  rather than modelled. Windows longer than a week overlap; the CI uses n × 7d/horizon (K4).
- **Fit vs holdout:** the last 26 weeks are held out. Ranking and the verdict use the older fit
  windows; the holdout is shown beside them. Strikes are not chosen from history (ATM only), so
  the holdout guards the width ranking and the regime, not strike selection.
- **Stats:** profit rate, mean P&L from the full payoff (not the profit rate), 95% CI, worst and
  best observed, n. Also the lognormal probability inside the breakevens at the body's mark IV.
- **Verdict:** thin history (< 52 fit windows) → historically negative (fit mean ≤ 0) → watch
  (holdout mean ≤ 0, CI includes zero, overlapping windows, or size below minimum) → historically
  positive. Thresholds are our choices.
- **Sizing:** quantity whose max loss fits equity × budget %, capped by the smallest top-of-book.
- **Not modelled:** settlement fees, early exits, margin paths, book-wide risk. The assistant tool
  `oggregator_iron_fly_scanner` returns the same rows; pair it with
  `oggregator_evaluate_structure` for book-wide worst loss.

Applying today's credit to past weekends is a comparison of price with the historical
distribution, not a trading backtest. A backtest needs archived Friday bids, asks and fees
per strike. Our short-straddle snapshots record only the ATM pair.

First live reading (2026-10-23 16:30 UTC, Deribit 25OCT26, forward ~81.5k, centre 82k, ~$98
of estimated taker fees for four legs): credits of $416–644 for 1k–4k wings. Over 40h Fri 16:00 →
Sun 08:00 windows since 2020, the fit mean was negative for every width and lookback (−$240 to
−$710 per fly, CIs excluding zero). Win rates were 25–44%, and the latest 26 weeks were less
negative (−$54 to −$179). This is consistent with the weekend short-straddle reconstruction
above: weekend premium at the bids, after a taker's costs, did not cover realized weekend moves.
Status: **observation**, one scan.

## Weekend variance weight (shared forecast)

`packages/core/src/services/vol-richness.ts` weights the Saturday–Sunday UTC share of an option's
remaining life at `WEEKEND_VARIANCE_WEIGHT` = 0.52× weekday variance, renormalized so a whole
week keeps the calendar forecast (`forecastVolUntil`). 0.52 is the pooled 2021–26 Sat–Sun vs
Mon–Fri hourly variance ratio (yearly 0.35–0.67; 0.39–0.47 since 2023). Venues quote weekends at
reduced variance. Without the weight, weekend-heavy short expiries look cheap every Friday, and
a Friday sell IV was judged against a forecast that was too high. Both straddle scanners and
the chain strip's per-expiry forecast curve use it. The constant-maturity 7D/30D richness tenors
stay in calendar time: a 7D window is always exactly 2/7 weekend, so its weight is 1, and the
ex-ante z-score history is calendar-based. The weight is a measurement, not a fitted forecast
input, and it does not model the Monday re-bid or event days.

## Weekend short straddle (sell Friday, buy back Monday): reconstruction

Date: 2026-10-02. Status: **hypothesis**, empirical reconstruction, not a validated edge.
Prompt: a claim that selling a BTC straddle every Friday and closing Monday makes money.

Method: for 300 Fridays (2021-01 to 2026-09), sell the Deribit ATM straddle on the next
Friday expiry. Leg IVs are inverted from the mark prices on Deribit trades in a 3h entry
window and a 4h exit window (history.deribit.com), and repriced with Black-76 on hourly
BTC-PERPETUAL closes. Costs: 0.03% of spot per leg in taker fees (capped at 12.5% of
premium) plus a 4 bp of spot half-spread per leg, on entry and exit. The spread is assumed,
not measured. P&L is split into theta (time at constant spot and IV), gamma (spot move),
and vega (IV change). Weeks without trades are skipped (2–8%). Reproduce with
`scripts/research/btc-weekly-straddles/` (`reconstruct.mjs`, then `analyze.mjs`). Data is
cached in its gitignored `.cache/`.

Findings:

- Weekend realized variance was 0.52–0.73× weekday variance (Fri 08→Mon 08 vs Mon 08→Fri 08
  UTC hourly RV, by year; 0.35–0.67 for Sat–Sun vs Mon–Fri UTC). Market makers already price this. Friday's 7D IV is low, and the
  same strike's IV is on average **+5.4 pts higher on Monday** (the weekend discount unwinds).
  Our own snapshots show it too: on 2026-09-25 spot moved −1% and IV went from ~30.5 to ~34.5.
- Unconditional Fri 08→Mon 08: about 0% of spot at mid and −0.29% net (95% CI −0.55 to −0.02),
  n=294, with a 61% win rate. The worst week (2024-08-02, −18% spot) lost 14.8% of spot.
  Other entry/exit times (Fri 16/20, Sun 20, Mon 00) were also ≤ 0 net. A high win rate
  with negative expectancy is the classic short-vol profile (K16).
- Conditional on information known Friday, **7D IV > max(RV7, RV30) + 5 pts AND RV7 ≤ RV30**:
  about +0.62% of spot net per weekend, CI excluding zero for all four timings tested
  (n=19–27, win 78–83%, worst −0.6% to −3.0%). The result grows with the threshold (0/3/5/8 pts)
  and is positive in 2021, 2022 and 2024. It is rare: about 5–10 weekends a year, 2 in 2025 and
  none in 2026 so far. Fri 16:00 → Mon 00:00 UTC had the smallest tails.
- The tercile split by IV level was look-ahead (IV trends down), so we replaced it with the
  ex-ante IV − RV condition above. About 24 condition × timing slices were inspected, so the
  conditional result can still be partly data-mined. The rule matches the scanner's existing
  hurdle (K12) and accelerating-RV flag (K15), which limits the freedom used.

Interpretation: market makers do not earn the weekend by selling cheap straddles at the bid.
They earn the spread from takers, delta-hedge, and quote weekends at reduced variance weight.
A taker selling every Friday pays the spread twice for theta that is mostly priced away.
Sell only when Friday IV clears realized vol by a margin and realized vol is calming. A
"cheap" verdict on a Friday means skip, not "sell anyway because it is the weekend".

Next: out-of-sample tracking from the live snapshots (Friday cohorts × 72h marks); measure
actual per-venue spreads instead of the 4 bp assumption; test strangles (K17). The weekend
variance weight is now in the shared forecast (above).

### Long 7D straddle held to expiry (same reconstruction)

Buy the Deribit ATM straddle on Fridays at 08:00 UTC, 2021-01 to 2026-09. Entry costs are as
above, plus a 0.015% settlement fee. Return is net P&L ÷ debit:

- All weeks: −3.6% (CI −15 to +8), n=294, win 33%, median −31%, best +739%. Weekly ATM IV
  averaged only 0.1 pt above the next 7 days' realized vol, so it was about fairly priced
  before costs.
- **IV < trailing realized** (the scanner's "cheap"): −12.1% (CI −23 to −1). IV more than
  5 pts below min(RV7, RV30): −40.5% (CI −60 to −21), win 15%. Realized spikes fade, and the
  market prices the fade. "Cheap to sell" does **not** mean "good to buy".
- IV below the scanner's mean-reverting forecast (0, −5, −10 pts): −3% to −15%, all CIs
  include zero. IV more than 10 pts below 180D realized: +10% (CI −13 to +34). Nothing tested
  is an edge.

Product rule: a long straddle is a paid bet on a move. Price the move, bound the loss to the
debit, and require the user's catalyst thesis. Never present it as the inverse of a cheap
short-straddle verdict.

## Is IV cheap or rich? Richness reading (chain strip, Alpha strip, IV Rank panel)

Problem (2026-10-02): the headline IVP ranked 30D DVOL against 365 daily closes. It read p3
while 7D IV (27.1%) sat 6.5 pts **below** 7D realized and 30D IV matched 30D realized. A one-year
self-percentile is pinned by one stress episode, barely moves intraday near its floor, drifts low
while BTC vol declines structurally, and never compares price with expected delivery. It is
sentiment context, not a richness measure (K13, K14; FlashAlpha's "self-relative vs
truth-relative" framing says the same).

`packages/core/src/services/vol-richness.ts` (route `/api/vol-richness`) now owns the forecast
model the Sell Straddle scanner uses, and reports per 7D and 30D constant-maturity tenor:

1. **Excess premium (main signal):** ATM IV − matched-horizon forecast − usual premium. The
   forecast and usual premium are the scanner's (see the straddle section). ±2 vol points reads
   as fair (our band, untested). An unknown baseline gives an unknown excess, never zero.
   Also: z-score and percentile of IV − forecast against its own daily ex-ante history (each
   point uses only candles closed by then). Points overlap heavily, so the z is descriptive.
2. **Cone percentile:** IV's rank among realized vols over the same horizon (K14).
3. **Intraday move:** z-score of current IV against the last 24h and 7d of 5-minute samples,
   the 24h IV change, and the 24h change in excess premium (forecast as of one daily candle
   earlier).
4. **Context, demoted:** 90-day IV percentile and the 7D/30D term structure. The 52-week DVOL
   IVP stays in the API (`level.percentile1y`, `/api/stats`, the DVOL chart, the assistant's
   market data) but was removed from the chain and Alpha strips on 2026-10-02 after Roberto
   judged it close to useless. Only its 52-week range survives, in the IV vs Fcst tooltip.

The chain strip computes the selected expiry's excess from the server's forecast curve (1–90 DTE)
and the 7D (≤14 DTE) or 30D usual premium. Alpha's `volatility.state` now derives from the 30D
excess premium (`stateSource: 'excess-premium'`) and falls back to the 90-day percentile only when
the excess is unknown. That changes the long-call and protective-put setup heuristics. The
credit-spread heuristic still uses raw IV − trailing 30D RV.

Known limits: the forecast anchors on daily-close 7D RV (8 closes, noisy, K4); hourly RV was not
adopted because the usual-premium baseline and the z-score history are measured against
daily-close realized vol, and mixing estimators would bias the excess. On 2026-10-02 the usual
premium was about 8.9 pts (7D) and 10.9 pts (30D), measured over a mostly falling-vol period, so
it may overstate what IV normally carries; this is why the live reading looked very cheap.

Daily history extended to 730 closes (2026-10-04, `DAILY_SPOT_HISTORY_DAYS` in
`packages/server/src/services.ts`), shared by the richness reading, both straddle scanners, and
Alpha market context. With 200 closes the 90D cone had 111 heavily overlapping windows (about one
independent sample). It now has 641. The 2024–26 history includes higher-vol stretches, so the
cone sits higher. On the day of the change, the cone percentile of the scanned BTC straddles fell from about p50 to
p33–40, and every row kept its verdict (sell: cheap, buy: expensive). The 30D usual premium can
now use about one year of DVOL-seeded IV: it fell from about 10.9 to 4.2 pts (13 independent
windows, up from about 5), and the BTC 30D excess moved from −7.5 (cheap) to −0.9 (fair). Alpha's
`volatility.state` follows. The 7D baseline is unchanged, because its IV history is still the
binding limit. The 14D range percentile in Alpha market context also ranks against 2 years now.
The forecast is unchanged, since its long-run window stays capped at 180 days.

The IV Rank panel draws the full cone (`volCone` on `/api/vol-richness`: min/p10/p25/p50/p75/
p90/max and current realized vol at 7/14/30/60/90 days) with the ATM IV term structure on top.
60D/90D IV percentiles in the chart are interpolated from those quantiles.

## Long call radar: model (Lotto radar, Advanced view)

Engineering derivation, not a reviewed book passage. Let S be the index, K the strike, p the
fee-adjusted ask per unit, T the time to expiry, σ the option's mark IV.

- Expiry breakeven K + p. `probabilityAboveBreakEven` is the risk-neutral N(d2) at σ; a 14%
  OTM, 10-DTE BTC call scores about 2%. It is not a forecast.
- 5×/10×/25× targets (changed 2026-09-29): the move must land at T/2, and the exit sells at the
  bid, so fair value must reach multiple·p / (1 − h) with h = (ask − bid)/(ask + bid). Before
  this change the target priced an instant move at fair value, which made short-dated, wide
  quotes look reachable: the 09OCT26 95k call showed +7.6% (1.41 implied moves), and needs
  +11.1% (2.9) under this model.
- `impliedMoveMultiple` divides the target move by ATM IV·√(T/2), the expected move over the
  same horizon. Ranking sorts on it, so a wide spread raises the required move directly.
- `touchProbability`: driftless-GBM barrier-touch odds of reaching the target by T/2 at σ.
- Advanced view scans 15–45 DTE with spreads ≤ 30%; Guided keeps 15–75 DTE.

## Break-even forecast (Analytics page)

Engineering derivation, not a reviewed book passage. Replaced the "Probability of Expiring
Above Strike" card on 2026-10-11. That card plotted Deribit/venue-averaged call delta (N(d1),
premium-adjusted on inverse venues) on an index-spaced strike axis and called it ITM probability.
At 31 DEC, ATM delta is about 0.61 while N(d2) is about 0.39.

- One expiry per view, Deribit marks only (BTC, ETH). It shows OTM strikes with Black-76
  |delta| ≤ 0.55. When a side is crowded, it keeps up to 7 strikes nearest the target deltas
  0.5 → 0.01.
- Break-even = K ± Black-76 premium (undiscounted, forward F). That premium matched Deribit's
  USD mark to within 0.2% (27NOV26, 2026-10-11).
- History: `BreakEvenService` stores one Deribit mark-IV smile per expiry (≤ 120 DTE) per hour
  and rebuilds each past break-even from (F, K, σ, T). Deribit's `get_mark_price_history` only
  covers volatility-index strikes (about 5 minutes for others), and hourly trade candles are
  mostly stale, so no backfill exists. Recording started 2026-10-11. Writes ride the daily
  deferred flush to `break_even_snapshots`.
- Projection holds F and σ fixed, so only time decay pulls the break-even onto the strike.
- **N(d2)** is the risk-neutral chance of finishing beyond the strike. **Hist** is the share of
  overlapping n-day log moves (n = round(DTE)) in 730 daily closes that finish beyond
  ln(K/F) after removing the sample mean. Removing the mean keeps the comparison about width
  and tails rather than the 2024–26 trend. Windows overlap (K4); the card reports the count and
  about windows/n independent samples. The gap is descriptive. It is not a validated edge, and
  history is unconditional, so it ignores the current vol regime.

## Long put and protective put: model (Long Put tab)

Engineering derivation, not a reviewed book passage: none of the sources in the ledger were
read for protective puts. Treat every number here as arithmetic on live quotes, not an edge.
Let S be the index at scan time, K the strike, p the fee-adjusted ask per unit of underlying,
h the units held, c the units covered by bought puts, and T the days to expiry.

- Floor distance (S − K)/S; cost p/S; annualized cost (p/S)·365/T so expiries compare.
- Hedged expiry P&L at price X: h(X − S) + c·max(K − X, 0) − c·p. It is linear below K, so
  the worst case is h(S − K) + c·p when c ≥ h, and h·S − c·K + c·p when ask size leaves c < h
  (the uncovered units stay exposed to zero). Contracts round **up** to the venue increment.
- Upside break-even S + p: the holding must rise by the premium before the insured position
  beats the uninsured one at expiry.
- Skew premium: put mark IV minus the ATM IV of the same chain. Positive skew means the floor
  is priced above ATM volatility; it is descriptive, not proof the put is overpriced.
- Outright long put (Advanced radar, "Bet"): breakeven K − p; 2×/5×/10× targets solve the
  Black-76 put for the forward at constant IV and time, so they are not odds or expiry payoffs.
  A put is worth at most K per unit, so a multiple above K/p is reported as unreachable.

The old `protectivePut` setup heuristic is no longer displayed for the Long Put tab (2026-11-09
client date). Protect and Bet now have separate candidate evaluation objectives. Legacy context
fields remain for compatibility with consumers outside the six revised strategy tabs. The
worst case uses today's index as the holding's value; it ignores the holding's cost basis,
margin paths, and early exit at mark.

## What Alpha knows, and what it does not

### Candidate evaluation (2026-11-09, client date)

Engineering implementation, not a new profitable strategy. See [the evaluation contract](../alpha-evaluation.md).
The six revised strategy tabs no longer display the shared favorable/watch/expensive setup
judgment. Their new evaluator freezes the actual selected quotes, units and expiry on request,
separates direction/objective, horizon-specific pricing context, observed stress, execution
checks and evidence, and accepts an optional explicit user return distribution.

- The pure evaluator lives in core; protocol owns Zod contracts. The server only loads existing
  market sources and adapts HTTP. There is no automatic action score or model-driven order.
- Historical measurements use completed, continuous daily perpetual-proxy candles. The
  reference forecast is weekend-adjusted for the actual remaining life, supports up to 90 days,
  and retains the unfitted 14-day mean-reversion assumption. The historical premium is labeled
  with its actual 7D/30D baseline and blended source; missing data never becomes a zero premium.
- Skew sentiment and volatility-cluster confidence remain observations, not direction or trade
  probability. RV acceleration, past returns and term slope are shown without untested gates.
- User expiry scenarios assume a lognormal terminal distribution with the entered arithmetic
  mean return and annual volatility. Expected payoff, profit probability and lower-tail mean
  P&L are conditional on those assumptions. Mean-return sensitivity is not a confidence interval.
  The analytic payoff integration handles flat-payoff atoms and partial/over-covered holdings.
- Unknown fees or reserve withhold net figures. Inverse settlement remains unsupported in the
  new evaluator; older spread references keep their disclosed hedged-premium assumption.
- The prospective journal is explicitly saved in browser IndexedDB, bounded at 500 evaluations,
  and exportable as JSON. Actual save time is distinct from evaluation time; outcomes cannot
  precede either. Evaluation snapshots cannot be edited in the UI. Outcomes are separate,
  one-time user reports (expiry, early exit or not traded), not verified fills or calibrated evidence.
- Existing workspace controls, quote routing, candidate rankings and the excluded straddle/iron-fly
  scanners remain. Spread statuses now describe market-model differences instead of WAIT/CHECK.

Validation checks arithmetic, financial invariants, I/O boundaries and workflow behavior. No
out-of-sample trading edge is established by this implementation. A physical directional model,
event-aware forecast, regime-conditioned ranking and statistically supported profitability
remain research questions requiring prospective records and chronological evaluation.

The sized card and per-venue alternatives use `features/alpha/spread-scanner.ts`.
The original leg tables and smile remain available. The old `verticalSpread.ts` analysis
still supports the original routing diagnostic API and its tests; its 10%/20% ROC heuristic
is **not** used as the sized card's decision threshold.

The reference model uses the mean of the two legs' venue forward inputs. Without a user
forecast, each leg is valued with Black-76 at its own mark IV, and the modeled spread value is
clamped to [0, qW]. Probability uses the IV of the leg strike nearest the breakeven. With a
forecast, both legs use the forecast vol. Until 2026-10-07 the market model averaged the two
legs' IVs. On wide pairs, such as a 40k short against an 85k long at 94%/34% IV, that inflated
the far OTM leg and showed about +$240 of phantom edge per 0.1 BTC. Edges from before that date
are not evidence. Model EV is signed entry cash less costs plus expected net intrinsic payoff. This is a simplified risk-neutral
pricing comparison, not a physical forecast. It omits smile dynamics, jumps, and model
parameter uncertainty. Positive model EV may be a model artifact.

**Ranking (since 2026-10-07):** first by whether the pair fits the budget, then by `edgeRatio`,
which is model EV ÷ the standard deviation of expiry P&L. That standard deviation is q times
the closed-form standard deviation of the lognormal price clamped to [L, H], using the
breakeven IV. Raw-dollar EV, and EV ÷ max loss, both put lopsided pairs first. Examples are
credits of $0–6 against $700 risk at 94–99% probability, and debits risking $9 for $490 at 1–2%.
In those pairs almost no money changes hands, so the costs look small. With no forecast, every
EV is roughly −costs, and the ratio then measures friction per unit of outcome risk. It favors
wider pairs up to the loss budget, because per-leg costs do not grow with width. This is a
choice for ordering rows, not a sourced rule. A higher ratio is not a recommendation (K2).

Alpha currently shows:

- Call/put credit and debit controls in the original builder.
- Manual equity, quantity, loss budget, and extra-cost reserve; these are not live account
  balances or approved margin. Default 1% / $0.25 are editable examples, not sourced rules.
- Selected-strike quotes and up to three ranked alternatives per active venue, for the
  selected expiry and strategy. Not an exhaustive cross-expiry optimizer.
- Entry bid/ask pricing, known normalized entry fees, quote/size eligibility, and exclusions.
- Size-adjusted payoff, breakeven, model EV, risk-neutral probability, and expiry scenarios.
  Expiry scenarios step spot by −2σ…+2σ with σ = ATM IV·√T (lognormal, so −2σ stays above
  zero), so a high-IV stock and BTC each get moves sized to their own implied range. Fixed
  ±5/10% is only the fallback when ATM IV is missing. The footnote states the breakeven move in
  % and σ.
- Read-only connected portfolio context. Candidate risk is not combined margin approval.
- Long Put tab: protective puts sized to a manually entered holding (tight floor / balanced /
  crash cover per expiry) and an outright long-put radar. Scan only; no orders.
- Sell Straddle tab: cross-expiry ATM short-straddle scan with the cheap-premium gates above,
  a stress-sized quantity, and walk-forward evidence. Scan only; no orders.
- Buy Straddle tab: the mirror at the asks, gated on a weekend-adjusted forecast and the vol
  cone, sized so the debit fits a max-loss budget. Scan only; no orders.
- Iron Fly tab: ATM short iron flies at four widths, today's credit scored on past
  same-hour-of-week settlement windows (fit + 26-week holdout), sized to a max-loss budget. Scan
  only; no orders.

Missing/unfinished research: calibrated physical return distributions, forecast errors,
event-aware BTC volatility, out-of-sample execution-cost studies, portfolio incremental
Greeks and margin, and a persistent filled-trade attribution journal. Do not imply these
exist because a reference-model EV is displayed.

## Thalex execution assumptions

Official fee rules checked on 2026-09-18:
[Thalex trading fees](https://support.thalex.com/hc/en-us/articles/7079268315665-What-trading-fees-does-Thalex-charge)
states that option-combo fees apply to the highest-fee leg, with a minimum trade fee.
The scanner applies that combo assumption and labels it. Separate leg orders do not
have the same fee treatment or atomicity. Public tier assumptions are not an account's
verified fee tier.

[Thalex combo order behavior](https://support.thalex.com/hc/en-us/articles/35274930686097-How-do-I-Place-Buy-Sell-Orders-and-What-Types-are-Supported)
describes net combo orders and outright-book execution. Our screen combines synchronized
outright quotes; it does not obtain an executable combo commitment or submit an order.
Check actual venue margin, fee tier, settlement costs, and order confirmation.

## Short trading review

This is our workflow adaptation, not a verbatim book rule or medical guidance.

1. **Thesis:** “By [expiry], I expect [range/direction/volatility], because [evidence].
   I am wrong if [invalidation].” Record the forecast before selecting an attractive quote.
2. **Risk:** State actual quantity, maximum expiry loss, percent of current equity,
   costs, free margin, and existing correlated exposure. If any required field is unknown,
   stop at research rather than treating it as a zero.
3. **Plan:** State entry price, exit condition, time limit, and review time. Record actual
   fills and outcomes afterward. No requirement to trade every session.

Do not confuse:

- High win rate with positive expectancy.
- Premium received with income earned.
- A profitable outcome with proof of skill, or a losing outcome with low intelligence.
- Positive theta with guaranteed daily cash.
- A bounded expiry payoff with bounded intraday margin needs.
- A price difference across venues with frictionless arbitrage.

## Research queue and evidence requirements

1. Richness: test whether the ±2-pt band, the 30D excess state, and the intraday z-scores
   predict subsequent IV − realized out-of-sample, net of costs. Evaluate an intraday RV estimator
   (hourly HAR-RV with jumps) with a baseline re-measured on the same estimator before adopting it.
2. Short vol: fit the forecast half-life and gate thresholds out-of-sample on BTC; add
   strangles/wings (K17), an event-implied move from the front two expiries (Sinclair
   pp. 52–54). 30D baselines became measurable on 2026-09-26 (DVOL seed + stored history);
   per-venue baselines need ~4 months of hourly venue history before they replace the blend.
3. Protective puts: measure BTC put skew cost against subsequent realized downside by
   tenor and moneyness, and test whether the `protectivePut` setup heuristic lowers the
   average annualized cost of a rolled floor. Record rolled-hedge drag, not single outcomes.
4. Re-upload Natenberg; render/OCR the auction document. Read the remaining targeted chapters
   on Greeks, skew, hedging costs, and forecast distributions; extend the source ledger.
5. Study matched-horizon BTC volatility forecasts. Compare IV, trailing RV, simple forecasts,
   and event-aware alternatives on rolling out-of-sample periods. Avoid future leakage.
6. Evaluate each strategy at contemporaneous bid/ask, fees, and tradable sizes. Record stale
   and absent quotes. Do not silently fill at marks or assumed midpoints.
7. Stress plausible BTC price jumps, IV/skew changes, and portfolio concentration separately
   from terminal payoff. Verify venue-specific collateral and margin rules.
8. Track net expectancy, average win/loss, drawdown, tail loss, fill rate, turnover, and
   forecast calibration. Account for overlapping positions and uncertainty intervals.
9. Only call an edge empirically supported after reproducible out-of-sample evidence and
   realistic execution assumptions. There is currently **no validated profitable BTC
   options strategy documented here**.

For each future finding append:

```text
Date / source / printed and PDF pages:
Principle:
Assumptions and counterexample:
BTC-specific hypothesis:
Required data and costs:
Test and out-of-sample result:
Status: reading note | hypothesis | tested finding | invalidated
Implementation / regression test:
```


## FLOW execution evidence (2026-10-26)

Engineering rules, not a validated trading edge. Sources reviewed:
[Deribit public trades](https://docs.deribit.com/api-reference/market-data/public-get_last_trades_by_currency),
[Bybit public trade stream](https://bybit-exchange.github.io/docs/v5/websocket/public/trade),
[OIC open-interest accounting](https://www.optionseducation.org/referencelibrary/faq/general-information),
and [Deribit account transaction logs](https://support.deribit.com/hc/en-us/articles/25944587269021-Transaction-log).
Reviewed fields: taker direction, execution/group identifiers, leg counts, trade sequences,
liquidation side, and public-versus-private position-effect evidence.

- Public buy/sell identifies an execution side. FLOW reconstructs opening/closing from OI
  and the recorded tape, with an explicit `inferred` label; it does not claim account confirmation.
- Label observed structures from exchange-linked execution legs and validated dates, strikes,
  sides and normalized quantities. An RFQ request ID or combo instrument name alone does not
  prove that separate prints belong to the same fill. Never group on time/size proximity alone.
- An exchange-reported missing leg, including an unseen futures hedge, makes a group partial.
  Old records without leg-count evidence retain unknown completeness. The structure describes
  observed legs, not an account's final holdings or trading motive.
- A spread's package direction can be a vendor convention or net cash direction. Display its
  bought and sold legs separately; do not relabel every leg using the package's direction.
- OI snapshots are observations about a market interval. Opening/opening adds OI,
  closing/closing removes OI, and opening/closing transfers it without net change.
  With interval volume V, OI change D and target quantity q, other trades can account for at
  most R = V − q of either direction. The target's minimum opening quantity is max(0, D − R);
  minimum closing is max(0, −D − R). These are conditional bounds, assuming complete tape,
  consistent units and timely OI. D = V supports all opening; D = −V supports all closing.
  D = 0 cannot distinguish a transfer from offsetting opening/closing portions.
- OI context must use the same venue and settlement-specific instrument, bracket the execution
  with recorded observations, show both timestamps and the actual interval, and flag missing
  samples or gaps (>25 minutes). This threshold is a display-quality rule, not a confidence model.
  Known sequence gaps, truncated queries, a missing target, |D| > V, and expiry settlement
  windows block attribution. Continuous internal sequences do not prove interval-edge coverage.
  Future OI is retrospective context, unavailable at execution;
  any predictive study must respect its observation time to avoid look-ahead leakage.
- Additional metadata is recorded prospectively in the existing trade JSON fields. Historical
  discarded fields stay absent. FLOW reconciliation reads the local tape and OI files; it does
  not wake Neon for automatic label refreshes. Archive-only history needs a local restore before
  it can be reconciled. Multi-leg blocks are matched to ordinary prints by execution IDs (RFQ
  request IDs additionally require the exact timestamp and matching quantity), never counted
  a second time in interval volume. An RFQ can also be resolved to a unique public block/combo
  execution within two seconds when its RFQ ID and every leg's direction and quantity match.
  Multiple matching executions remain unlinked. This handles Deribit's RFQ-versus-print
  timestamp skew; a common public execution timestamp is then used for the OI bracket.
- Deribit ticker OI now retains its own exchange timestamp. Mark/index updates carrying old OI
  cannot refresh that timestamp. The recorder saves each OI change plus a five-minute heartbeat
  for subscribed instruments; it does not claim coverage of unsubscribed contracts. Quantities
  are converted from contract counts to base units. Coarse Deribit altcoin snapshots lack stored
  contract sizes and therefore cannot be attributed; fresh ticker records carry normalized units.
- Fast OI persists in `FLOW_OI_SQLITE_PATH` (default `.cache/flow-oi.sqlite`). It is independent
  of Neon availability. Seven days remain locally after archival; unarchived rows are retained
  through outages. Daily uploads use gzip-compressed JSON arrays of `FlowOiTick` in
  `flow_oi_archives.payload`, with a SHA-256 payload key for idempotency. There are no online
  archive reads or shutdown uploads. `MARKET_DATA_DB_FLUSH_INTERVAL_MS` is clamped to ≥24h,
  including failure retries, and the adjacent `.last-flush` file persists the last attempt across
  restarts. Keep that marker with the SQLite file. Apply migration `0041_create_flow_oi_archives.sql`.

Implementation: `core/flow-analysis.ts`, `server/flow-evidence-service.ts`, and the FLOW evidence
panel. Regression coverage includes partial groups, duplicate prints, cross-market separation,
invalid ratios, storage round trips, OI gaps, all four inferred actions, exhaustive small-volume
accounting mixtures, other trades explaining a positive OI change, stale OI timestamps, and
24h sync throttling through failures/restarts. These tests validate accounting and labeling,
not predictive profitability.

## Paradex portfolio parity (2026-11-17)

Engineering integration evidence, not a new book review or validated trading edge.
Official account, fills, order-book and authentication contracts were checked alongside public
production and testnet API responses. See [implementation and limits](../paradex-portfolio-parity.md).

- Imported perpetual exposure is signed base size. Positional marks exclude running funding
  when reconstructed from venue unrealized P&L; option fill accounting excludes perpetual fills.
- Recorded option fills initially cover 90 days. Their fees and realized P&L are historical
  observations, not guaranteed lifetime coverage. Entry IV requires opening fills and an
  underlying price at those fills; first-observed IV remains explicitly a proxy.
- Public option summaries can show UI-only liquidity absent from the API order book. A live
  BTC option check returned an empty API book and a two-sided interactive book at the same
  sequence. Dashboard close estimates therefore use the interactive endpoint and matching
  public interactive fees; the core runtime supports an explicitly separate API mode.
- Paradex maintenance thresholds use the venue's reported requirement. Holding that requirement
  fixed while moving spot is an approximation, not native post-trade margin approval. No
  hypothetical-order margin preview is claimed. Thalex's maintenance ratio does not transfer.
- Mainnet/testnet tokens, histories, depth estimates and leaderboard eligibility are isolated.


## FLOW history and unchanged OI review (2026-11-17, client date)

Engineering diagnosis, not a new book review or trading edge. Local API reproduction found
identical OI readings bracketing Bybit prints over 1–2 seconds. The ticker envelope timestamp
is when Bybit generates the message, not a guarantee that OI reflects every contemporaneous
execution ([official ticker contract](https://bybit-exchange.github.io/docs/v5/websocket/public/ticker)).
Unchanged sampled OI leaves the target position effect ambiguous. Position transfer, offsetting
opening/closing volume, and reporting lag cannot be distinguished from those samples alone.
The UI now reports an unknown position effect with unchanged sampled OI as context. Legacy
`offsetting` responses receive the same presentation; no transfer or account action is asserted.
A multi-leg group with unknown effect does not inherit its first leg's verdict. Sub-minute
OI intervals display in seconds, so a one-second bracket is not rounded to `0.0 min`.

The early-UTC-day historical chart also had a reproducible rendering defect: a single candle
produced only an SVG move command, and the 15-minute flow bucket midpoint could lie beyond
the selected end time. A single candle now has a visible marker. Bucket placement and execution
queries use the intersection with the selected window, retaining the original bucket identity.
Candle requests include the bucket covering an unaligned custom start.
Regression coverage checks single-candle rendering, partial buckets, selection, boundaries,
and unchanged-OI labels. These changes do not establish complete tape coverage or OI latency.


### FLOW display scope (2026-11-17, client date)

Roberto requested removal of the position-effect datapoint. Flow rows and expanded execution
leg tables now display structure, execution side, instruments, and quantities without inferred
opening/closing labels or unknown position-effect placeholders. Expanded evidence retains the
observed OI samples and timestamps as market context. Automatic OI-refresh sockets for row
labels were removed; opening evidence still fetches the recorded metadata and sample context.

## Observed daily skew records (2026-11-20)

Engineering definition for the additive Spike Premium Alerts widget; no new book passages,
exchange execution rules or strategy-performance evidence were reviewed. At matched 25-delta
put/call IV, synthetic put-rich bid = P_bid_IV − C_ask_IV and ask = P_ask_IV − C_bid_IV;
call-rich bid = −put-rich ask and ask = −put-rich bid. These are quoted IV differences,
not executable combo prices, realized premiums or a demonstrated trading edge. General IV
level changes and relative skew changes are distinct. Spot direction does not gate records.

The runtime tracks independent earlier observed bid/ask maxima per actual expiry and tenor.
Both must be exceeded in one valid sample to alert; the first sample only seeds. Samples are
10 seconds apart, restricted to fresh sized two-sided quotes with matching settlement and
25-delta interpolation inside 15–35 delta, without extrapolation. Exact displayed expiries
are nearest listed 30/90/180/365-day proxies, pinned for each Pacific calendar session.
Local history preserves the observed daily baseline across process restarts; it cannot
reconstruct earlier intraday records or missed ticks during downtime. Pacific midnight follows
America/Los_Angeles daylight saving rules. Tests cover reciprocal quote signs, interpolation,
one-sided/stale/invalid inputs, independent high-water marks, first-sample/restart behavior,
midnight requests and 23/25-hour DST sessions. This feature establishes descriptive quote
records and does not estimate subsequent returns, transaction costs or execution probability.

Dollar context for observed skew records (2026-11-20): the user requested money amounts in
addition to IV. Engineering units: reference underlying notional = chosen BTC/ETH base size
× median venue index price of all supporting quote observations; per-side premium indication
= chosen size × explicit normalized `usdPerBase`, interpolated with the same delta weights as
IV. Underlying notional and option premium are distinct from executed flow or liquidity
available for that size. Do not multiply by contract size a second time or substitute the
legacy `usd` field when its normalization is unknown. Missing index/normalization withholds
only the affected dollar readout. Old saved observations keep their existing skew baseline
and have unavailable money context; no backward reconstruction from current prices.
Quantity changes are presentation only and do not change the trigger. Flow-style sound uses
the shared preference and cue family, with tier intensity based on this reference quantity,
not a claim about actual trade size. These are UI/normalization derivations with regression
checks; no new external sources, book passages, execution rules or performance evidence.

## BTC exposure surface engineering validation (2026-12-19 UTC)

The offline engine in `packages/core/src/core/exposure-surface.ts` projects one captured
Deribit BTC frame. It holds mark IV by strike, relative forward basis and inferred
positions fixed. A common percentage shock scales each contract's spot and forward.
The first usable spot labels the price axis. IV is fractional. Settlement removes
each contract at its timestamp. The legacy one-hour GEX floor remains confined to
the existing profile. Estimated settlement timestamps and old quotes require
visible warnings in the consuming UI.

For the existing forward-based gamma convention, dollar GEX per 1% is signed
BTC quantity times gamma times spot squared times 0.01. In the zero-rate
forward model, differentiating call delta N(d1) or put delta N(d1) minus one
with respect to elapsed hours gives phi(d1) times d2 divided by twice the
hours remaining. Multiply by signed BTC quantity for BTC per hour. Its negative
times scenario spot is a hypothetical delta-neutral rebalance in USD per hour.
This is an instantaneous rate. Integrating a full hour near expiry requires
repricing along the path and stopping at settlement.

Flow mode requires a matched book with positive current OI. Books older than
30 minutes or observed after capture cannot supply positions. Other unmatched
legs use the conventional call-long, put-short assumption when some coverage
exists. Flow share weights attribution by absolute gamma contributions.
Gross mode hides directional outputs. A missing cell is unavailable. Signed
crossings use linear interpolation and extrema use strict grid neighbors.
The underResolved flag warns when a strike's local price step exceeds its
one-standard-deviation fractional move. Refine the grid before interpreting
narrow peaks.

Engineering tests compare the 81-point current slice with the legacy unanchored
profile above one hour and check analytical charm against centered delta
differences at 30 and 60 seconds. A synthetic 100-contract check at 60% IV
and eight hours remaining placed the first-column gamma crossing at USD
49,850.16 on 81 points and USD 49,850.46 on 801 points. This example does
not bound interpolation error on other books. No participant identities,
realized hedging flows, trading costs or predictive returns were measured.

## Exposure replay and open interest reconciliation (2026-12-19 UTC)

The exposure surface reconciles a valid book snapshot against current OI between
dealer ticks. If OI falls, it scales the signed position and attributed quantity
by current OI divided by book OI. If OI rises, only the increment uses the
conventional call-long or put-short prior. This is a modeling assumption.
The dashboard counts partially inferred contracts among fallback contracts.
A book with zero prior OI cannot anchor a signed flow estimate.

Replay uses capture timestamps, recorded books and candles completed by the
capture cutoff. The one-hour history reprices prior frames on the selected
absolute price grid within each recorded frame's support. The tests cover
future frame exclusion, gaps, settlement, signed quantity reconciliation and
reproducibility after restoring compressed frames. They validate software
behavior and provide no evidence of predictive returns.

## Multi-venue BTC exposure panels (2026-12-19 UTC)

The implied range is spot plus or minus spot times annualized ATM IV times
the square root of remaining time to expiry in 365-day years. ATM is the mean
of available marks at the nearest strike to spot, including ties. Mark IV
must be positive and timestamped within 60 seconds of the frame. The band
uses the latest recorded marks available at each candle close (up to 7½ minutes old). Current bounds extend horizontally. Its realized coverage is untested.

The taker panel uses up to one hour of the shared in-memory BTC tape,
filtered to the frame's expiry and instruments. It estimates delta with
trade IV and the trade index as a zero-basis forward proxy. Signed delta
times the BTC amount is positive for bought calls and sold puts. The test
pairs a bought call with a sold put under identical inputs and verifies one
BTC of net delta for one BTC on each side. Missing IDs, blocks and identified combo legs
are excluded. Missing trade IV or index uses the snapshot mark or common
spot. These estimates can use information observed after the trade and
are counted separately. Trade IDs are scoped by venue and instrument.
Trade size uses the Flow contract multiplier. Buffer truncation, feed gaps,
basis and participant ambiguity limit interpretation. These observations
cannot establish customer identity, actual hedge trades or future returns.

For the combined surface, contracts must settle at 08:00 UTC on the selected
date and have a quote no more than 60 seconds old. The common spot is the
median of venue median indices, falling back to the median forward if all
indices are missing. Rebase each forward by its local forward-to-index
ratio when both are available. An index alone implies zero basis. A forward
alone retains its quoted value. OI uses each contract's BTC multiplier.
The dealer book updates independently of surface refreshes. Archived
Deribit-only frames retain their original scope.

## BTC Exposure validation

Calculation checks use finite differences of Black-76 delta for the conventional signed and gross Gamma and conventional Charm. Net Flow Gamma must fit within gross Gamma. Comparing a five-minute projection at the subsequently observed price against the next recomputed snapshot measures changes in the estimated book and inputs. It cannot verify inferred dealer direction. The separate one-hour standardized spot moves use the earlier ATM volatility and matching expiry and venue set. Overlapping windows are dependent. See `packages/web/src/features/exposure-surface/README.md` for the local report and interpretation.
