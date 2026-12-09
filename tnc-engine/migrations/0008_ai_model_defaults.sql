UPDATE system_settings SET value = '@cf/qwen/qwen3.8-27b', updated_at = datetime('now')
WHERE key = 'ai_primary_model';

UPDATE system_settings SET value = '@cf/meta/llama-4-scout-17b-16e-instruct', updated_at = datetime('now')
WHERE key = 'ai_fallback_model';
