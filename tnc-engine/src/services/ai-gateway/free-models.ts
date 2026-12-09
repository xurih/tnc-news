import type { AiProviderId } from './types';

/**
 * FREE_ONLY whitelist: only these models may be invoked while free_only_mode is on.
 * Unknown / paid models are rejected before any provider API call.
 * Keep Workers AI entries accurate so worst-case Neuron preflight works.
 */
const FREE_MODEL_ALLOWLIST: Record<AiProviderId, ReadonlySet<string>> = {
  workers_ai: new Set([
    '@cf/qwen/qwen3.8-27b',
    '@cf/meta/llama-4-scout-17b-16e-instruct',
    '@cf/meta/llama-3.2-3b-instruct',
    '@cf/meta/llama-3.2-1b-instruct',
    '@cf/meta/llama-3.1-8b-instruct-fp8-fast',
  ]),
  groq: new Set([
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
    'llama-3.1-8b-instant',
    'llama-3.3-70b-versatile',
    'llama-3.1-70b-versatile',
    'qwen/qwen3-32b',
    'gemma2-9b-it',
  ]),
  gemini: new Set([
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash',
    'gemini-3.8-flash',
    'gemini-flash-lite-latest',
    'gemini-flash-latest',
    'gemini-2.0-flash',
    'gemini-2.0-flash-lite',
    'gemini-2.0-flash-001',
    'gemini-1.5-flash',
    'gemini-1.5-flash-8b',
  ]),
  // OpenRouter free catalog requires the :free suffix (or openrouter/free router).
  openrouter: new Set([
    'openrouter/free',
    'recursive/flint-v1.1:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'google/gemma-4-31b-it:free',
    'google/gemma-4-26b-a4b-it:free',
    'liquid/lfm-3-1.7b:free',
    'meta-llama/llama-3.2-3b-instruct:free',
    'meta-llama/llama-3.3-70b-instruct:free',
    'qwen/qwen3-30b-a3b:free',
    'google/gemma-2-9b-it:free',
    'mistralai/mistral-7b-instruct:free',
  ]),
  // NVIDIA NIM free credits vary; do not treat as free unless explicitly allowlisted later.
  nvidia: new Set([]),
  // Self-hosted Ollama has $0 inference cost for TNC.
  ollama: new Set(['*']),
};

export function normalizeModelId(model: string): string {
  return model.trim().toLowerCase();
}

export function isWhitelistedFreeModel(provider: AiProviderId, model: string): boolean {
  const allow = FREE_MODEL_ALLOWLIST[provider];
  if (!allow) return false;
  if (allow.has('*')) return Boolean(model.trim());
  const id = model.trim();
  if (allow.has(id)) return true;
  // OpenRouter convention: any *:free tag is free-tier.
  if (provider === 'openrouter' && /:free$/i.test(id)) return true;
  return allow.has(normalizeModelId(id));
}

/** True when the model id is a paid / billable route that FREE_ONLY must refuse. */
export function isPaidModelRoute(provider: AiProviderId, model: string): boolean {
  const id = model.trim();
  if (!id) return true;
  if (provider === 'openrouter') {
    return !/:free$/i.test(id);
  }
  if (provider === 'nvidia') {
    // NIM free credits are not treated as a guaranteed free route.
    return true;
  }
  if (provider === 'ollama') {
    return false;
  }
  return !isWhitelistedFreeModel(provider, id);
}

export function listWhitelistedFreeModels(provider: AiProviderId): string[] {
  const allow = FREE_MODEL_ALLOWLIST[provider];
  if (!allow) return [];
  return [...allow].filter((m) => m !== '*');
}
