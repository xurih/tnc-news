-- External AI providers: require free-account confirmation and paid-route prohibition.
-- Does not enable any provider or touch Workers AI / other projects.

INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES
  ('provider_groq_free_account_ok', 'false', datetime('now')),
  ('provider_groq_forbid_paid_routes', 'true', datetime('now')),
  ('provider_gemini_free_account_ok', 'false', datetime('now')),
  ('provider_gemini_forbid_paid_routes', 'true', datetime('now')),
  ('provider_openrouter_free_account_ok', 'false', datetime('now')),
  ('provider_openrouter_forbid_paid_routes', 'true', datetime('now')),
  ('provider_nvidia_free_account_ok', 'false', datetime('now')),
  ('provider_nvidia_forbid_paid_routes', 'true', datetime('now')),
  ('provider_ollama_free_account_ok', 'false', datetime('now')),
  ('provider_ollama_forbid_paid_routes', 'true', datetime('now')),
  ('provider_workers_ai_free_account_ok', 'false', datetime('now')),
  ('provider_workers_ai_forbid_paid_routes', 'true', datetime('now'));

-- Keep Workers AI off (isolation).
UPDATE system_settings SET value = 'false', updated_at = datetime('now')
WHERE key IN ('provider_workers_ai_enabled', 'provider_workers_ai_terms_ok', 'provider_workers_ai_free_account_ok');
