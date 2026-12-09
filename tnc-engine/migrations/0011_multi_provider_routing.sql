-- Multi-provider FREE_ONLY routing defaults.
-- Does NOT enable Workers AI. Does NOT touch other projects.

INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES
  ('ai_routing_mode', 'smart_free', datetime('now')),
  ('provider_groq_daily_call_limit', '120', datetime('now')),
  ('provider_gemini_daily_call_limit', '100', datetime('now')),
  ('provider_openrouter_daily_call_limit', '80', datetime('now')),
  ('provider_ollama_daily_call_limit', '200', datetime('now')),
  ('provider_nvidia_daily_call_limit', '0', datetime('now')),
  ('provider_workers_ai_daily_call_limit', '0', datetime('now'));

-- Keep Workers AI fully off (protect Thuini and other platforms on the shared CF account).
UPDATE system_settings SET value = 'false', updated_at = datetime('now')
WHERE key IN (
  'provider_workers_ai_enabled',
  'provider_workers_ai_terms_ok',
  'provider_workers_ai_free_account_ok'
);

UPDATE system_settings SET value = '0', updated_at = datetime('now')
WHERE key = 'provider_workers_ai_daily_call_limit';

UPDATE system_settings SET value = 'true', updated_at = datetime('now')
WHERE key IN ('free_only_mode', 'ai_pause_on_quota', 'account_isolation_mode', 'workers_ai_backup_only');

UPDATE system_settings SET value = '0', updated_at = datetime('now')
WHERE key = 'ai_daily_cost_limit_usd';
