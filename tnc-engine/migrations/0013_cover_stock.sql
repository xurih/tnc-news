-- Copyright-free cover stock pool (Wikimedia Commons / Openverse).
-- Images are stored once; assignment avoids reuse across published articles.

CREATE TABLE IF NOT EXISTS cover_stock (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  source_url TEXT NOT NULL,
  source_url_hash TEXT NOT NULL UNIQUE,
  landing_url TEXT,
  title TEXT,
  license TEXT NOT NULL,
  attribution TEXT,
  category_hint TEXT,
  keywords TEXT,
  width INTEGER,
  height INTEGER,
  r2_key TEXT,
  content_hash TEXT,
  status TEXT NOT NULL DEFAULT 'available', -- available | reserved | used | rejected
  used_article_id TEXT,
  used_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cover_stock_status ON cover_stock(status, category_hint);
CREATE INDEX IF NOT EXISTS idx_cover_stock_keywords ON cover_stock(keywords);
CREATE INDEX IF NOT EXISTS idx_cover_stock_used_article ON cover_stock(used_article_id);

CREATE TABLE IF NOT EXISTS cover_stock_usage (
  id TEXT PRIMARY KEY,
  stock_id TEXT NOT NULL,
  article_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(article_id),
  UNIQUE(stock_id)
);

INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES
  ('cover_stock_enabled', 'true', datetime('now')),
  ('cover_stock_min_available', '120', datetime('now')),
  ('cover_stock_seed_batch', '60', datetime('now')),
  ('cover_stock_prefer_photos', 'true', datetime('now'));
