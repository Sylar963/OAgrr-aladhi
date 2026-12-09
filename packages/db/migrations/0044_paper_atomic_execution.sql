-- S0.5 atomic Paper execution (CR-SIM-005). Additive only: never rewrites
-- historical economics. Aborts before any constraint is added when the
-- preflight finds an anomaly; repair needs its own reconciliation change.
DO $$
DECLARE
  anomalies TEXT := '';
  n BIGINT;
BEGIN
  SELECT COUNT(*) INTO n FROM (
    SELECT account_id FROM paper_cash_ledger WHERE reason = 'init'
    GROUP BY account_id HAVING COUNT(*) > 1
  ) d;
  IF n > 0 THEN anomalies := anomalies || format(' duplicate_init=%s', n); END IF;

  SELECT COUNT(*) INTO n FROM paper_accounts a
  WHERE NOT EXISTS (
    SELECT 1 FROM paper_cash_ledger c WHERE c.account_id = a.id AND c.reason = 'init'
  );
  IF n > 0 THEN anomalies := anomalies || format(' missing_init=%s', n); END IF;

  SELECT COUNT(*) INTO n FROM (
    SELECT account_id, ref_id FROM paper_cash_ledger
    WHERE reason = 'fill' AND ref_id IS NOT NULL
    GROUP BY account_id, ref_id HAVING COUNT(*) > 1
  ) d;
  IF n > 0 THEN anomalies := anomalies || format(' duplicate_fill_ref=%s', n); END IF;

  SELECT COUNT(*) INTO n FROM paper_cash_ledger WHERE reason = 'fill' AND ref_id IS NULL;
  IF n > 0 THEN anomalies := anomalies || format(' null_fill_ref=%s', n); END IF;

  SELECT COUNT(*) INTO n FROM paper_cash_ledger c
  WHERE c.reason = 'fill' AND c.ref_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM paper_fills f WHERE f.id = c.ref_id);
  IF n > 0 THEN anomalies := anomalies || format(' orphan_fill_ref=%s', n); END IF;

  SELECT COUNT(*) INTO n FROM paper_cash_ledger c
  JOIN paper_fills f ON f.id = c.ref_id
  JOIN paper_orders o ON o.id = f.order_id
  WHERE c.reason = 'fill' AND o.account_id <> c.account_id;
  IF n > 0 THEN anomalies := anomalies || format(' cross_account_fill_ref=%s', n); END IF;

  SELECT COUNT(*) INTO n FROM paper_fills f
  WHERE NOT EXISTS (
    SELECT 1 FROM paper_cash_ledger c WHERE c.reason = 'fill' AND c.ref_id = f.id
  );
  IF n > 0 THEN anomalies := anomalies || format(' fill_missing_cash=%s', n); END IF;

  SELECT COUNT(*) INTO n FROM paper_cash_ledger c
  JOIN paper_fills f ON f.id = c.ref_id
  WHERE c.reason = 'fill'
    AND abs(
      c.delta_usd
      - ((CASE WHEN f.side = 'buy' THEN -1 ELSE 1 END) * f.price_usd * f.quantity - f.fees_usd)
    ) > 0.000001;
  IF n > 0 THEN anomalies := anomalies || format(' fill_cash_mismatch=%s', n); END IF;

  SELECT COUNT(*) INTO n FROM (
    SELECT p.account_id
    FROM paper_positions p
    FULL OUTER JOIN (
      SELECT o.account_id, f.underlying, f.expiry, f.strike, f.option_right,
             SUM(CASE WHEN f.side = 'buy' THEN f.quantity ELSE -f.quantity END) AS net
      FROM paper_fills f JOIN paper_orders o ON o.id = f.order_id
      GROUP BY o.account_id, f.underlying, f.expiry, f.strike, f.option_right
    ) r
      ON r.account_id = p.account_id AND r.underlying = p.underlying AND r.expiry = p.expiry
     AND r.strike = p.strike AND r.option_right = p.option_right
    WHERE abs(COALESCE(p.net_quantity, 0) - COALESCE(r.net, 0)) > 0.0000001
  ) d;
  IF n > 0 THEN anomalies := anomalies || format(' net_quantity_mismatch=%s', n); END IF;

  IF anomalies <> '' THEN
    RAISE EXCEPTION 'paper atomic preflight failed:%', anomalies;
  END IF;
END $$;

ALTER TABLE paper_accounts
  ADD COLUMN IF NOT EXISTS state_version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE paper_accounts
  ADD CONSTRAINT paper_accounts_state_version_check CHECK (state_version >= 0);

ALTER TABLE paper_fills
  ADD COLUMN IF NOT EXISTS iv NUMERIC(12, 6);

ALTER TABLE paper_orders
  ADD COLUMN IF NOT EXISTS account_state_version BIGINT,
  ADD COLUMN IF NOT EXISTS actor_kind TEXT,
  ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE paper_cash_ledger
  ADD COLUMN IF NOT EXISTS account_state_version BIGINT,
  ADD COLUMN IF NOT EXISTS actor_kind TEXT,
  ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE paper_trade_notes
  ADD COLUMN IF NOT EXISTS account_state_version BIGINT,
  ADD COLUMN IF NOT EXISTS actor_kind TEXT,
  ADD COLUMN IF NOT EXISTS actor_id TEXT;
ALTER TABLE paper_trade_activity
  ADD COLUMN IF NOT EXISTS account_state_version BIGINT,
  ADD COLUMN IF NOT EXISTS actor_kind TEXT,
  ADD COLUMN IF NOT EXISTS actor_id TEXT;

ALTER TABLE paper_orders ADD CONSTRAINT paper_orders_audit_check CHECK (
  (account_state_version IS NULL AND actor_kind IS NULL AND actor_id IS NULL)
  OR (account_state_version >= 0 AND actor_kind IN ('user', 'settlement', 'auth', 'funded', 'system')
      AND actor_id IS NOT NULL)
);
ALTER TABLE paper_cash_ledger ADD CONSTRAINT paper_cash_ledger_audit_check CHECK (
  (account_state_version IS NULL AND actor_kind IS NULL AND actor_id IS NULL)
  OR (account_state_version >= 0 AND actor_kind IN ('user', 'settlement', 'auth', 'funded', 'system')
      AND actor_id IS NOT NULL AND ref_id IS NOT NULL)
);
ALTER TABLE paper_trade_notes ADD CONSTRAINT paper_trade_notes_audit_check CHECK (
  (account_state_version IS NULL AND actor_kind IS NULL AND actor_id IS NULL)
  OR (account_state_version >= 0 AND actor_kind IN ('user', 'settlement', 'auth', 'funded', 'system')
      AND actor_id IS NOT NULL)
);
ALTER TABLE paper_trade_activity ADD CONSTRAINT paper_trade_activity_audit_check CHECK (
  (account_state_version IS NULL AND actor_kind IS NULL AND actor_id IS NULL)
  OR (account_state_version >= 0 AND actor_kind IN ('user', 'settlement', 'auth', 'funded', 'system')
      AND actor_id IS NOT NULL)
);

ALTER TABLE paper_cash_ledger ADD CONSTRAINT paper_cash_ledger_fill_ref_check
  CHECK (reason <> 'fill' OR ref_id IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS paper_cash_ledger_fill_ref_uidx
  ON paper_cash_ledger (account_id, ref_id)
  WHERE reason = 'fill' AND ref_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS paper_cash_ledger_init_uidx
  ON paper_cash_ledger (account_id)
  WHERE reason = 'init';
