-- Multi-provider AI gateway: free-only mode, usage ledger, atomic quota.

CREATE TABLE IF NOT EXISTS ai_usage (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  neurons REAL NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  free_tier INTEGER NOT NULL DEFAULT 1,
  reservation_id TEXT,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_day ON ai_usage (day, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_provider ON ai_usage (day, provider, status);

CREATE TABLE IF NOT EXISTS ai_quota_day (
  day TEXT PRIMARY KEY,
  neurons_reserved REAL NOT NULL DEFAULT 0,
  neurons_committed REAL NOT NULL DEFAULT 0,
  neurons_limit REAL NOT NULL DEFAULT 10000,
  calls_reserved INTEGER NOT NULL DEFAULT 0,
  calls_committed INTEGER NOT NULL DEFAULT 0,
  calls_limit INTEGER NOT NULL DEFAULT 200,
  cost_reserved_usd REAL NOT NULL DEFAULT 0,
  cost_committed_usd REAL NOT NULL DEFAULT 0,
  cost_limit_usd REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO system_settings (key, value, updated_at) VALUES
  ('free_only_mode', 'true', datetime('now')),
  ('ai_primary_provider', 'workers_ai', datetime('now')),
  ('ai_primary_model', '@cf/qwen/qwen3.8-27b', datetime('now')),
  ('ai_fallback_model', '@cf/meta/llama-4-scout-17b-16e-instruct', datetime('now')),
  ('workers_ai_daily_neuron_limit', '10000', datetime('now')),
  ('ai_daily_cost_limit_usd', '0', datetime('now')),
  ('ai_pause_on_quota', 'true', datetime('now')),
  ('provider_workers_ai_enabled', 'true', datetime('now')),
  ('provider_workers_ai_terms_ok', 'true', datetime('now')),
  ('provider_groq_enabled', 'false', datetime('now')),
  ('provider_groq_terms_ok', 'false', datetime('now')),
  ('provider_nvidia_enabled', 'false', datetime('now')),
  ('provider_nvidia_terms_ok', 'false', datetime('now')),
  ('provider_openrouter_enabled', 'false', datetime('now')),
  ('provider_openrouter_terms_ok', 'false', datetime('now')),
  ('provider_gemini_enabled', 'false', datetime('now')),
  ('provider_gemini_terms_ok', 'false', datetime('now')),
  ('provider_ollama_enabled', 'false', datetime('now')),
  ('provider_ollama_terms_ok', 'false', datetime('now')),
  ('ollama_base_url', '', datetime('now'));

-- Remove misleading fixed per-call estimate from ops defaults (kept key optional for migration safety).
UPDATE system_settings SET value = '0', updated_at = datetime('now')
WHERE key = 'ai_cost_per_call_usd';

UPDATE system_settings SET value = '0', updated_at = datetime('now')
WHERE key = 'ai_daily_cost_limit_usd';
