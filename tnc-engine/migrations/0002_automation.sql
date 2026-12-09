-- Isolate test content from production surfaces.
ALTER TABLE articles ADD COLUMN is_test INTEGER NOT NULL DEFAULT 0;
ALTER TABLE articles ADD COLUMN risk_level TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE articles ADD COLUMN pipeline_run_id TEXT;
ALTER TABLE articles ADD COLUMN fingerprint TEXT;

CREATE INDEX IF NOT EXISTS idx_articles_test_status
  ON articles (is_test, status, pinned DESC, published_at DESC);

CREATE INDEX IF NOT EXISTS idx_articles_fingerprint
  ON articles (fingerprint);

ALTER TABLE sources ADD COLUMN kind TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE sources ADD COLUMN feed_url TEXT;
ALTER TABLE sources ADD COLUMN poll_minutes INTEGER NOT NULL DEFAULT 60;
ALTER TABLE sources ADD COLUMN last_success_at TEXT;
ALTER TABLE sources ADD COLUMN last_error TEXT;
ALTER TABLE sources ADD COLUMN fail_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN category_hint TEXT;

CREATE TABLE IF NOT EXISTS source_items (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  external_id TEXT,
  url TEXT,
  title TEXT NOT NULL,
  summary TEXT,
  raw_json TEXT,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  article_id TEXT,
  is_test INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_source_items_status
  ON source_items (status, fetched_at DESC);

CREATE INDEX IF NOT EXISTS idx_source_items_source
  ON source_items (source_id, fetched_at DESC);

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  collected INTEGER NOT NULL DEFAULT 0,
  deduped INTEGER NOT NULL DEFAULT 0,
  edited INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 0,
  threads_posted INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS metric_daily (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key)
);

INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES
  ('auto_collect_enabled', 'false', datetime('now')),
  ('auto_publish_master', 'false', datetime('now')),
  ('pipeline_test_mode', 'true', datetime('now')),
  ('collect_interval_minutes', '5', datetime('now')),
  ('next_pipeline_at', '', datetime('now')),
  ('ai_calls_today', '0', datetime('now')),
  ('ai_calls_day', '', datetime('now')),
  ('ai_daily_limit', '200', datetime('now')),
  ('last_pipeline_run_at', '', datetime('now')),
  ('last_pipeline_status', '', datetime('now'));

-- Seed licensed / government-oriented sources (enabled selectively).
INSERT OR IGNORE INTO sources (id, name, url, license, enabled, notes, created_at, updated_at, kind, feed_url, poll_minutes, category_hint) VALUES
  ('src_cwa_warn', '中央氣象署－天氣警特報', 'https://www.cwa.gov.tw', '政府資料開放授權條款-第1版', 1, '官方天氣警特報 RSS', datetime('now'), datetime('now'), 'rss', 'https://www.cwa.gov.tw/rss/Data/cwa_warning.xml', 5, '即時'),
  ('src_cwa_eq', '中央氣象署－地震報告', 'https://www.cwa.gov.tw', '政府資料開放授權條款-第1版', 1, '官方地震報告 RSS', datetime('now'), datetime('now'), 'rss', 'https://www.cwa.gov.tw/rss/Data/eq.xml', 5, '即時'),
  ('src_motc_news', '交通部－新聞稿', 'https://www.motc.gov.tw', '政府資料開放授權條款-第1版', 1, '交通部新聞 RSS', datetime('now'), datetime('now'), 'rss', 'https://www.motc.gov.tw/ch/home.jsp?id=14&parentpath=0&mcustomize=news_rss.jsp', 15, '生活'),
  ('src_ey_news', '行政院－新聞', 'https://www.ey.gov.tw', '政府資料開放授權條款-第1版', 1, '行政院新聞 RSS', datetime('now'), datetime('now'), 'rss', 'https://www.ey.gov.tw/Page/RSS/48B33CEBCD022496', 15, '社會'),
  ('src_twse_news', '臺灣證券交易所－新聞', 'https://www.twse.com.tw', '請依證交所網站公開資訊合理使用', 1, '證交所新聞列表 API/HTML 轉採', datetime('now'), datetime('now'), 'twse', 'https://www.twse.com.tw/rwd/zh/announcement/notice', 30, '生活'),
  ('src_npa_news', '內政部警政署－新聞', 'https://www.npa.gov.tw', '政府資料開放授權條款-第1版', 1, '警政署新聞 RSS', datetime('now'), datetime('now'), 'rss', 'https://www.npa.gov.tw/NPA/npaRSS.xml', 15, '社會'),
  ('src_mohw_news', '衛生福利部－新聞', 'https://www.mohw.gov.tw', '政府資料開放授權條款-第1版', 0, '衛福部新聞（預設關閉，啟用前確認 feed）', datetime('now'), datetime('now'), 'rss', 'https://www.mohw.gov.tw/rss-mp-1.html', 30, '生活'),
  ('src_taipei', '台北市政府－最新消息', 'https://www.gov.taipei', '政府資料開放授權條款-第1版', 1, '北市府新聞 RSS', datetime('now'), datetime('now'), 'rss', 'https://www.gov.taipei/NewsRSS.aspx', 20, '社會'),
  ('src_newtaipei', '新北市政府－新聞', 'https://www.ntpc.gov.tw', '政府資料開放授權條款-第1版', 0, '新北市新聞（預設關閉）', datetime('now'), datetime('now'), 'rss', '', 30, '社會'),
  ('src_kaohsiung', '高雄市政府－新聞', 'https://www.kcg.gov.tw', '政府資料開放授權條款-第1版', 0, '高雄市新聞（預設關閉）', datetime('now'), datetime('now'), 'rss', '', 30, '社會'),
  ('src_manual', '人工編採', NULL, 'internal', 1, 'Newsroom 人工建立與審核', datetime('now'), datetime('now'), 'manual', NULL, 1440, NULL);
