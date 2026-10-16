-- Pre-use rollback only. After any atomic mutation, containment is `halt`
-- with this schema retained so state versions are never reused.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM paper_accounts WHERE state_version > 0)
     OR EXISTS (SELECT 1 FROM paper_orders WHERE account_state_version IS NOT NULL)
     OR EXISTS (SELECT 1 FROM paper_cash_ledger WHERE account_state_version IS NOT NULL)
     OR EXISTS (SELECT 1 FROM paper_trade_notes WHERE account_state_version IS NOT NULL)
     OR EXISTS (SELECT 1 FROM paper_trade_activity WHERE account_state_version IS NOT NULL) THEN
    RAISE EXCEPTION 'paper atomic rollback refused: atomic writes exist; select halt instead';
  END IF;
END $$;

DROP INDEX IF EXISTS paper_cash_ledger_init_uidx;
DROP INDEX IF EXISTS paper_cash_ledger_fill_ref_uidx;

ALTER TABLE paper_cash_ledger DROP CONSTRAINT IF EXISTS paper_cash_ledger_fill_ref_check;
ALTER TABLE paper_trade_activity DROP CONSTRAINT IF EXISTS paper_trade_activity_audit_check;
ALTER TABLE paper_trade_notes DROP CONSTRAINT IF EXISTS paper_trade_notes_audit_check;
ALTER TABLE paper_cash_ledger DROP CONSTRAINT IF EXISTS paper_cash_ledger_audit_check;
ALTER TABLE paper_orders DROP CONSTRAINT IF EXISTS paper_orders_audit_check;

ALTER TABLE paper_trade_activity
  DROP COLUMN IF EXISTS actor_id,
  DROP COLUMN IF EXISTS actor_kind,
  DROP COLUMN IF EXISTS account_state_version;
ALTER TABLE paper_trade_notes
  DROP COLUMN IF EXISTS actor_id,
  DROP COLUMN IF EXISTS actor_kind,
  DROP COLUMN IF EXISTS account_state_version;
ALTER TABLE paper_cash_ledger
  DROP COLUMN IF EXISTS actor_id,
  DROP COLUMN IF EXISTS actor_kind,
  DROP COLUMN IF EXISTS account_state_version;
ALTER TABLE paper_orders
  DROP COLUMN IF EXISTS actor_id,
  DROP COLUMN IF EXISTS actor_kind,
  DROP COLUMN IF EXISTS account_state_version;

ALTER TABLE paper_fills DROP COLUMN IF EXISTS iv;

ALTER TABLE paper_accounts DROP CONSTRAINT IF EXISTS paper_accounts_state_version_check;
ALTER TABLE paper_accounts DROP COLUMN IF EXISTS state_version;
