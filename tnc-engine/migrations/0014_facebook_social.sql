-- Facebook Page auto-publish (defaults OFF — admin enables after testing)
INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES
  ('auto_facebook_enabled', 'false', datetime('now')),
  ('facebook_daily_limit', '50', datetime('now')),
  ('facebook_posts_today', '0', datetime('now')),
  ('facebook_posts_day', '', datetime('now')),
  ('facebook_min_interval_sec', '120', datetime('now')),
  ('facebook_last_post_at', '', datetime('now'));
