CREATE TABLE IF NOT EXISTS news_impact (
  id text PRIMARY KEY,
  detected_at timestamptz NOT NULL,
  payload jsonb NOT NULL
);
