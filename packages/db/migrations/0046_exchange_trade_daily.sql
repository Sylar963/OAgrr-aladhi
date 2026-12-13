CREATE TABLE exchange_trade_daily (
  account_id text NOT NULL,
  venue text NOT NULL,
  trade_day date NOT NULL,
  underlying text NOT NULL,
  fills bigint NOT NULL,
  bought double precision NOT NULL,
  sold double precision NOT NULL,
  fees double precision,
  realized double precision,
  missing_fees bigint NOT NULL,
  missing_realized bigint NOT NULL,
  first_fill timestamptz NOT NULL,
  last_fill timestamptz NOT NULL,
  PRIMARY KEY (account_id, venue, trade_day, underlying),
  FOREIGN KEY (account_id, venue) REFERENCES exchange_portfolio_sync ON DELETE CASCADE
);

ALTER TABLE exchange_portfolio_sync ADD COLUMN daily_initialized boolean NOT NULL DEFAULT false;

CREATE TABLE exchange_trade_dirty_days (
  account_id text NOT NULL,
  venue text NOT NULL,
  trade_day date NOT NULL,
  PRIMARY KEY (account_id, venue, trade_day)
);

-- Lock a conflicting marker even when it needs no change, so a concurrent refresh
-- cannot consume it before this transaction's trade changes become visible.
CREATE FUNCTION exchange_mark_trade_day() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    INSERT INTO exchange_trade_dirty_days
      SELECT DISTINCT account_id, venue, (traded_at AT TIME ZONE 'UTC')::date FROM old_trades
      ORDER BY 1,2,3
    ON CONFLICT (account_id, venue, trade_day) DO UPDATE SET trade_day = excluded.trade_day WHERE false;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    INSERT INTO exchange_trade_dirty_days
      SELECT DISTINCT account_id, venue, (traded_at AT TIME ZONE 'UTC')::date FROM new_trades
      ORDER BY 1,2,3
    ON CONFLICT (account_id, venue, trade_day) DO UPDATE SET trade_day = excluded.trade_day WHERE false;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER exchange_trade_insert AFTER INSERT ON exchange_portfolio_trades
REFERENCING NEW TABLE AS new_trades FOR EACH STATEMENT EXECUTE FUNCTION exchange_mark_trade_day();
CREATE TRIGGER exchange_trade_update AFTER UPDATE ON exchange_portfolio_trades
REFERENCING OLD TABLE AS old_trades NEW TABLE AS new_trades FOR EACH STATEMENT EXECUTE FUNCTION exchange_mark_trade_day();
CREATE TRIGGER exchange_trade_delete AFTER DELETE ON exchange_portfolio_trades
REFERENCING OLD TABLE AS old_trades FOR EACH STATEMENT EXECUTE FUNCTION exchange_mark_trade_day();

CREATE FUNCTION exchange_reset_trade_days() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE exchange_portfolio_sync SET daily_initialized = false WHERE daily_initialized;
  DELETE FROM exchange_trade_daily;
  DELETE FROM exchange_trade_dirty_days;
  RETURN NULL;
END $$;

CREATE TRIGGER exchange_trade_reset AFTER TRUNCATE ON exchange_portfolio_trades
FOR EACH STATEMENT EXECUTE FUNCTION exchange_reset_trade_days();

CREATE FUNCTION exchange_refresh_trade_days(acct text, market text, max_days integer)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  initialized boolean;
  d date;
  refreshed integer := 0;
BEGIN
  SELECT daily_initialized INTO STRICT initialized FROM exchange_portfolio_sync
    WHERE account_id = acct AND venue = market FOR UPDATE;
  IF NOT initialized THEN
    INSERT INTO exchange_trade_dirty_days
      SELECT DISTINCT acct, market, (traded_at AT TIME ZONE 'UTC')::date
      FROM exchange_portfolio_trades WHERE account_id = acct AND venue = market
      ON CONFLICT DO NOTHING;
    UPDATE exchange_portfolio_sync SET daily_initialized = true
      WHERE account_id = acct AND venue = market;
  END IF;
  FOR d IN
    SELECT trade_day FROM exchange_trade_dirty_days WHERE account_id = acct AND venue = market
    ORDER BY trade_day LIMIT max_days FOR UPDATE SKIP LOCKED
  LOOP
    DELETE FROM exchange_trade_daily WHERE account_id = acct AND venue = market AND trade_day = d;
    INSERT INTO exchange_trade_daily
      SELECT acct, market, d, underlying, count(*),
        coalesce(sum(price_usd * amount) FILTER (WHERE direction = 'buy'), 0),
        coalesce(sum(price_usd * amount) FILTER (WHERE direction = 'sell'), 0),
        sum(fee_usd), sum(realized_pnl_usd), count(*) - count(fee_usd),
        count(*) - count(realized_pnl_usd), min(traded_at), max(traded_at)
      FROM exchange_portfolio_trades
      WHERE account_id = acct AND venue = market
        AND traded_at >= (d::timestamp AT TIME ZONE 'UTC')
        AND traded_at < ((d+1)::timestamp AT TIME ZONE 'UTC')
      GROUP BY underlying;
    DELETE FROM exchange_trade_dirty_days WHERE account_id = acct AND venue = market AND trade_day = d;
    refreshed := refreshed + 1;
  END LOOP;
  RETURN refreshed;
END $$;
