CREATE TABLE IF NOT EXISTS articles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  excerpt TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  cover_url TEXT,
  category TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  source_name TEXT,
  source_url TEXT,
  author TEXT NOT NULL DEFAULT 'TNC 編輯',
  status TEXT NOT NULL DEFAULT 'draft',
  pinned INTEGER NOT NULL DEFAULT 0,
  sensitive INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  seo_title TEXT,
  seo_description TEXT,
  og_image TEXT
);

CREATE INDEX IF NOT EXISTS idx_articles_status_published
  ON articles (status, pinned DESC, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_articles_category
  ON articles (category, status, published_at DESC);

CREATE TABLE IF NOT EXISTS social_posts (
  id TEXT PRIMARY KEY,
  article_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  external_id TEXT,
  external_url TEXT,
  payload_text TEXT,
  error_message TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT NOT NULL,
  next_retry_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (article_id, platform),
  UNIQUE (dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_social_status
  ON social_posts (status, next_retry_at);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT,
  license TEXT,
  enabled INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_runs (
  id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL,
  status TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_job_runs_created
  ON job_runs (created_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  actor TEXT,
  detail_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES
  ('emergency_stop', 'false', datetime('now')),
  ('scheduled_publish_enabled', 'false', datetime('now')),
  ('auto_threads_enabled', 'true', datetime('now')),
  ('threads_daily_limit', '50', datetime('now')),
  ('threads_posts_today', '0', datetime('now')),
  ('threads_posts_day', '', datetime('now'));

INSERT OR IGNORE INTO sources (id, name, url, license, enabled, notes, created_at, updated_at) VALUES
  ('src_gov_data', '政府資料開放平臺', 'https://data.gov.tw', '政府資料開放授權條款', 0, '優先導入具商業利用授權之政府開放資料', datetime('now'), datetime('now')),
  ('src_manual', '人工編採', NULL, 'internal', 1, 'Newsroom 人工建立與審核', datetime('now'), datetime('now'));
