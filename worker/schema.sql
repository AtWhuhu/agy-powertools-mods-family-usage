CREATE TABLE IF NOT EXISTS members (
  member_id TEXT PRIMARY KEY,
  member_name TEXT NOT NULL,
  member_color TEXT NOT NULL,
  plugin_version TEXT NOT NULL,
  last_synced_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_buckets (
  member_id TEXT NOT NULL,
  hour_ms INTEGER NOT NULL,
  source TEXT NOT NULL,
  model_id TEXT NOT NULL,
  requests INTEGER NOT NULL,
  success INTEGER NOT NULL,
  errors INTEGER NOT NULL,
  recorded INTEGER NOT NULL,
  retries INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  thinking_tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (member_id, hour_ms, source, model_id)
);

CREATE INDEX IF NOT EXISTS idx_usage_buckets_hour ON usage_buckets(hour_ms);
