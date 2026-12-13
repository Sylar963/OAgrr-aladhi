DROP TRIGGER exchange_trade_reset ON exchange_portfolio_trades;
DROP TRIGGER exchange_trade_insert ON exchange_portfolio_trades;
DROP TRIGGER exchange_trade_update ON exchange_portfolio_trades;
DROP TRIGGER exchange_trade_delete ON exchange_portfolio_trades;
DROP FUNCTION exchange_refresh_trade_days(text, text, integer);
DROP FUNCTION exchange_reset_trade_days();
DROP FUNCTION exchange_mark_trade_day();
DROP TABLE exchange_trade_dirty_days, exchange_trade_daily;
ALTER TABLE exchange_portfolio_sync DROP COLUMN daily_initialized;
