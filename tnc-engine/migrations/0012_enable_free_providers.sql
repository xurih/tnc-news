-- Enable verified independent free providers after secret + connectivity checks.
-- Workers AI remains fully disabled.

UPDATE system_settings SET value = 'true', updated_at = datetime('now')
WHERE key IN (
  'provider_groq_enabled',
  'provider_groq_terms_ok',
  'provider_groq_free_account_ok',
  'provider_groq_forbid_paid_routes',
  'provider_gemini_enabled',
  'provider_gemini_terms_ok',
  'provider_gemini_free_account_ok',
  'provider_gemini_forbid_paid_routes',
  'provider_openrouter_enabled',
  'provider_openrouter_terms_ok',
  'provider_openrouter_free_account_ok',
  'provider_openrouter_forbid_paid_routes',
  'free_only_mode',
  'ai_pause_on_quota',
  'account_isolation_mode',
  'workers_ai_backup_only'
);

UPDATE system_settings SET value = 'false', updated_at = datetime('now')
WHERE key IN (
  'provider_workers_ai_enabled',
  'provider_workers_ai_terms_ok',
  'provider_workers_ai_free_account_ok',
  'provider_nvidia_enabled'
);

UPDATE system_settings SET value = 'groq', updated_at = datetime('now')
WHERE key = 'ai_primary_provider';

UPDATE system_settings SET value = 'openai/gpt-oss-120b', updated_at = datetime('now')
WHERE key = 'ai_primary_model';

UPDATE system_settings SET value = 'gemini-3.5-flash-lite', updated_at = datetime('now')
WHERE key = 'ai_fallback_model';

UPDATE system_settings SET value = 'smart_free', updated_at = datetime('now')
WHERE key = 'ai_routing_mode';

UPDATE system_settings SET value = '0', updated_at = datetime('now')
WHERE key IN ('ai_daily_cost_limit_usd', 'provider_workers_ai_daily_call_limit');
