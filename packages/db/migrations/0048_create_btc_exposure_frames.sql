CREATE TABLE IF NOT EXISTS btc_exposure_frames (
  slot_ts TIMESTAMPTZ PRIMARY KEY,
  payload_gzip BYTEA NOT NULL
);
