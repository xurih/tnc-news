-- Production readiness: source timing, events, verification, media, quotas.

ALTER TABLE source_items ADD COLUMN published_at TEXT;
ALTER TABLE source_items ADD COLUMN event_key TEXT;
ALTER TABLE source_items ADD COLUMN image_url TEXT;
ALTER TABLE source_items ADD COLUMN image_license TEXT;

ALTER TABLE articles ADD COLUMN source_published_at TEXT;
ALTER TABLE articles ADD COLUMN event_id TEXT;
ALTER TABLE articles ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'unverified';
ALTER TABLE articles ADD COLUMN cover_license TEXT;

ALTER TABLE sources ADD COLUMN reuse_policy TEXT NOT NULL DEFAULT 'headline_only';
ALTER TABLE sources ADD COLUMN next_poll_at TEXT;
ALTER TABLE sources ADD COLUMN max_concurrency INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sources ADD COLUMN retry_max INTEGER NOT NULL DEFAULT 3;
ALTER TABLE sources ADD COLUMN sector TEXT NOT NULL DEFAULT 'gov';

CREATE INDEX IF NOT EXISTS idx_source_items_event ON source_items (event_key);
CREATE INDEX IF NOT EXISTS idx_source_items_published ON source_items (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_sources_next_poll ON sources (enabled, next_poll_at);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  title_canonical TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  source_count INTEGER NOT NULL DEFAULT 1,
  verification_status TEXT NOT NULL DEFAULT 'unverified',
  article_id TEXT,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS event_sources (
  event_id TEXT NOT NULL,
  source_item_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  PRIMARY KEY (event_id, source_item_id)
);

CREATE INDEX IF NOT EXISTS idx_events_status ON events (verification_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_test ON events (is_test, updated_at DESC);

INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES
  ('ai_cost_usd_today', '0', datetime('now')),
  ('ai_cost_day', '', datetime('now')),
  ('ai_daily_cost_limit_usd', '5', datetime('now')),
  ('ai_cost_per_call_usd', '0.01', datetime('now')),
  ('threads_min_interval_sec', '120', datetime('now')),
  ('threads_last_post_at', '', datetime('now')),
  ('max_article_age_hours', '36', datetime('now')),
  ('min_sources_for_verify', '2', datetime('now'));

-- Align existing government/open sources with reuse policy.
UPDATE sources SET reuse_policy = 'ogdl', sector = 'weather', updated_at = datetime('now')
WHERE id IN ('src_cwa_warn', 'src_cwa_eq');

UPDATE sources SET reuse_policy = 'ogdl', sector = 'traffic', updated_at = datetime('now')
WHERE id = 'src_motc_news';

UPDATE sources SET reuse_policy = 'ogdl', sector = 'gov', updated_at = datetime('now')
WHERE id IN ('src_ey_news', 'src_npa_news', 'src_mohw_news', 'src_taipei', 'src_newtaipei', 'src_kaohsiung');

UPDATE sources SET reuse_policy = 'attribution_summary', sector = 'finance', updated_at = datetime('now')
WHERE id = 'src_twse_news';

UPDATE sources SET reuse_policy = 'internal', sector = 'gov', updated_at = datetime('now')
WHERE id = 'src_manual';
