-- 10-minute samples of each open paper trade until settlement: the underlying price and every
-- leg's mark and executable close price. Written through the daily deferred flush.
CREATE TABLE IF NOT EXISTS paper_trade_marks (
  trade_id TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  underlying TEXT NOT NULL,
  underlying_price_usd DOUBLE PRECISION,
  legs JSONB NOT NULL,
  PRIMARY KEY (trade_id, ts)
);
