DO $$
BEGIN
 IF EXISTS (SELECT FROM exchange_trade_dirty_days) OR EXISTS(SELECT FROM exchange_portfolio_sync WHERE NOT daily_initialized)
 THEN RAISE EXCEPTION 'Backfill incomplete'; END IF;
 IF EXISTS (
 WITH raw AS (
 SELECT account_id, venue, underlying, (traded_at AT TIME ZONE 'UTC')::date AS trade_day,
 count(*) AS fills, coalesce(sum(price_usd*amount) FILTER (WHERE direction='buy'),0) AS bought,
 coalesce(sum(price_usd*amount) FILTER (WHERE direction='sell'),0) AS sold,
 sum(fee_usd) AS fees, sum(realized_pnl_usd) AS realized,
 count(*)-count(fee_usd) AS missing_fees, count(*)-count(realized_pnl_usd) AS missing_realized,
 min(traded_at) AS first_fill,max(traded_at) AS last_fill
 FROM exchange_portfolio_trades GROUP BY 1,2,3,4)
 SELECT FROM raw r FULL JOIN exchange_trade_daily d USING (account_id,venue,underlying,trade_day)
 WHERE (r.fills,r.missing_fees,r.missing_realized,r.first_fill,r.last_fill,round(r.bought::numeric,8),round(r.sold::numeric,8),round(r.fees::numeric,8),round(r.realized::numeric,8))
 IS DISTINCT FROM
 (d.fills,d.missing_fees,d.missing_realized,d.first_fill,d.last_fill,round(d.bought::numeric,8),round(d.sold::numeric,8),round(d.fees::numeric,8),round(d.realized::numeric,8)))
 THEN RAISE EXCEPTION 'Daily reconciliation failed'; END IF;
END $$;
SELECT count(*) AS buckets,sum(fills) AS fills FROM exchange_trade_daily;
