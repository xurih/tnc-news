-- Isolate TNC NEWS from shared Cloudflare account free AI / platform quotas.
-- Do not change account-level settings or other projects' resources.

-- Prefer independent free commercial-capable APIs; Workers AI is backup-only and capped.
UPDATE system_settings SET value = 'false', updated_at = datetime('now')
WHERE key = 'provider_workers_ai_enabled';

UPDATE system_settings SET value = 'false', updated_at = datetime('now')
WHERE key = 'provider_workers_ai_terms_ok';

UPDATE system_settings SET value = '1500', updated_at = datetime('now')
WHERE key = 'workers_ai_daily_neuron_limit';

UPDATE system_settings SET value = 'groq', updated_at = datetime('now')
WHERE key = 'ai_primary_provider';

UPDATE system_settings SET value = 'llama-3.1-8b-instant', updated_at = datetime('now')
WHERE key = 'ai_primary_model';

UPDATE system_settings SET value = '@cf/qwen/qwen3.8-27b', updated_at = datetime('now')
WHERE key = 'ai_fallback_model';

UPDATE system_settings SET value = 'true', updated_at = datetime('now')
WHERE key IN ('free_only_mode', 'ai_pause_on_quota');

UPDATE system_settings SET value = '0', updated_at = datetime('now')
WHERE key = 'ai_daily_cost_limit_usd';

-- Platform resource budgets (TNC-only; does not touch other Workers/D1).
INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES
  ('workers_ai_backup_only', 'true', datetime('now')),
  ('collect_sources_per_tick', '4', datetime('now')),
  ('collect_concurrency', '1', datetime('now')),
  ('collect_source_retry_max', '2', datetime('now')),
  ('pipeline_items_per_run', '6', datetime('now')),
  ('d1_statements_soft_limit_per_run', '400', datetime('now')),
  ('queue_jobs_per_tick', '2', datetime('now')),
  ('cron_min_interval_sec', '900', datetime('now')),
  ('account_isolation_mode', 'true', datetime('now'));

-- Cap today's quota row if already created.
UPDATE ai_quota_day SET
  neurons_limit = 1500,
  cost_limit_usd = 0,
  updated_at = datetime('now')
WHERE day = date('now');
