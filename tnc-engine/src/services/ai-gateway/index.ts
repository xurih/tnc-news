import { bumpMetric } from '../../db/metrics';
import { getSetting, setSetting } from '../../db/settings';
import type { Env } from '../../env';
import { newId, nowIso } from '../../http';
import {
  providerDefaultModels,
  WORKERS_AI_FREE_NEURONS_PER_DAY,
} from './pricing';
import { runGeminiCompletion } from './providers/gemini';
import { runOpenAiCompatibleCompletion } from './providers/openai-compatible';
import { runWorkersAiCompletion } from './providers/workers-ai';
import {
  commitReservation,
  getQuotaSnapshot,
  parseNumberSetting,
  releaseReservation,
  reserveQuota,
  todayUtc,
} from './quota';
import {
  AiProviderDisabledError,
  AiQuotaPausedError,
  type AiCompletionRequest,
  type AiCompletionResult,
  type AiGatewayStatus,
  type AiProviderId,
  type ProviderHealth,
} from './types';

const PROVIDER_LABELS: Record<AiProviderId, string> = {
  workers_ai: 'Cloudflare Workers AI',
  groq: 'Groq',
  nvidia: 'NVIDIA NIM',
  openrouter: 'OpenRouter',
  gemini: 'Google Gemini',
  ollama: 'Ollama (self-hosted)',
};

function secretPresent(value: string | undefined): boolean {
  return Boolean(value?.trim());
}

export async function isFreeOnlyMode(env: Env): Promise<boolean> {
  return (await getSetting(env, 'free_only_mode', 'true')) !== 'false';
}

async function providerFlags(env: Env, id: AiProviderId) {
  const enabled = (await getSetting(env, `provider_${id}_enabled`, id === 'workers_ai' ? 'true' : 'false')) === 'true';
  const termsOk =
    (await getSetting(env, `provider_${id}_terms_ok`, id === 'workers_ai' ? 'true' : 'false')) ===
    'true';
  return { enabled, termsOk };
}

export async function listProviderHealth(env: Env): Promise<ProviderHealth[]> {
  const freeOnly = await isFreeOnlyMode(env);
  const ollamaUrl = (await getSetting(env, 'ollama_base_url', '')).trim();

  const defs: Array<{
    id: AiProviderId;
    secretConfigured: boolean;
    freeCapable: boolean;
    notes: string;
  }> = [
    {
      id: 'workers_ai',
      secretConfigured: Boolean(env.AI),
      freeCapable: true,
      notes: '優先使用每日 10,000 Neurons 免費額度。FREE_ONLY_MODE 下不得產生付費 Neurons。',
    },
    {
      id: 'groq',
      secretConfigured: secretPresent(env.GROQ_API_KEY),
      freeCapable: true,
      notes: '預留介面。須確認帳號免費額度資格、模型授權與正式營運條款後才能啟用。禁止多帳號規避限制。',
    },
    {
      id: 'nvidia',
      secretConfigured: secretPresent(env.NVIDIA_API_KEY),
      freeCapable: true,
      notes: '預留 NVIDIA NIM 介面。啟用前須確認授權與營運條款。',
    },
    {
      id: 'openrouter',
      secretConfigured: secretPresent(env.OPENROUTER_API_KEY),
      freeCapable: true,
      notes: '預留 OpenRouter 介面。僅在條款允許的免費路由下可與 FREE_ONLY_MODE 併用。',
    },
    {
      id: 'gemini',
      secretConfigured: secretPresent(env.GEMINI_API_KEY),
      freeCapable: true,
      notes: '預留 Gemini 介面。啟用前須確認 Google AI 免費額度與營運條款。',
    },
    {
      id: 'ollama',
      secretConfigured: Boolean(ollamaUrl),
      freeCapable: true,
      notes: '自架 Ollama（零 API 成本）。設定 ollama_base_url 並確認條款後啟用。',
    },
  ];

  const out: ProviderHealth[] = [];
  for (const d of defs) {
    const flags = await providerFlags(env, d.id);
    // In free-only mode, paid-only providers stay non-ready even if enabled.
    const ready =
      flags.enabled &&
      flags.termsOk &&
      d.secretConfigured &&
      (d.freeCapable || !freeOnly);
    out.push({
      id: d.id,
      label: PROVIDER_LABELS[d.id],
      enabled: flags.enabled,
      termsOk: flags.termsOk,
      secretConfigured: d.secretConfigured,
      freeCapable: d.freeCapable,
      ready,
      models: providerDefaultModels(d.id),
      notes: d.notes,
    });
  }
  return out;
}

async function logUsage(
  env: Env,
  row: {
    provider: string;
    model: string;
    status: string;
    promptTokens: number;
    completionTokens: number;
    neurons: number;
    costUsd: number;
    freeTier: boolean;
    reservationId?: string;
    errorMessage?: string;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO ai_usage (
      id, day, provider, model, status, prompt_tokens, completion_tokens, total_tokens,
      neurons, cost_usd, free_tier, reservation_id, error_message, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      newId('aiu'),
      todayUtc(),
      row.provider,
      row.model,
      row.status,
      row.promptTokens,
      row.completionTokens,
      row.promptTokens + row.completionTokens,
      row.neurons,
      row.costUsd,
      row.freeTier ? 1 : 0,
      row.reservationId ?? null,
      row.errorMessage ?? null,
      nowIso(),
    )
    .run();
}

async function todayUsageStats(env: Env) {
  const day = todayUtc();
  const row = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success,
       SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
       SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) AS paused,
       SUM(prompt_tokens) AS prompt_tokens,
       SUM(completion_tokens) AS completion_tokens,
       SUM(neurons) AS neurons,
       SUM(cost_usd) AS cost_usd
     FROM ai_usage WHERE day = ?`,
  )
    .bind(day)
    .first<{
      success: number | null;
      failed: number | null;
      paused: number | null;
      prompt_tokens: number | null;
      completion_tokens: number | null;
      neurons: number | null;
      cost_usd: number | null;
    }>();

  const success = row?.success || 0;
  const failed = row?.failed || 0;
  const paused = row?.paused || 0;
  const attempts = success + failed;
  return {
    success,
    failed,
    paused,
    promptTokens: row?.prompt_tokens || 0,
    completionTokens: row?.completion_tokens || 0,
    neurons: row?.neurons || 0,
    costUsd: Number((row?.cost_usd || 0).toFixed(6)),
    successRate: attempts ? Number(((success / attempts) * 100).toFixed(1)) : 0,
  };
}

export async function getAiGatewayStatus(env: Env): Promise<AiGatewayStatus> {
  const snap = await getQuotaSnapshot(env);
  const providers = await listProviderHealth(env);
  const today = await todayUsageStats(env);
  return {
    freeOnlyMode: await isFreeOnlyMode(env),
    primaryProvider: (await getSetting(env, 'ai_primary_provider', 'workers_ai')) as AiProviderId,
    primaryModel: await getSetting(env, 'ai_primary_model', '@cf/qwen/qwen3.8-27b'),
    fallbackModel: await getSetting(env, 'ai_fallback_model', '@cf/meta/llama-4-scout-17b-16e-instruct'),
    pauseOnQuota: (await getSetting(env, 'ai_pause_on_quota', 'true')) !== 'false',
    quota: {
      day: snap.day,
      neuronsReserved: snap.neuronsReserved,
      neuronsCommitted: snap.neuronsCommitted,
      neuronsLimit: snap.neuronsLimit,
      neuronsRemaining: Math.max(
        snap.neuronsLimit - snap.neuronsReserved - snap.neuronsCommitted,
        0,
      ),
      callsReserved: snap.callsReserved,
      callsCommitted: snap.callsCommitted,
      callsLimit: snap.callsLimit,
      callsRemaining: Math.max(snap.callsLimit - snap.callsReserved - snap.callsCommitted, 0),
      costReservedUsd: snap.costReservedUsd,
      costCommittedUsd: snap.costCommittedUsd,
      costLimitUsd: snap.costLimitUsd,
      costRemainingUsd: Math.max(
        Number((snap.costLimitUsd - snap.costReservedUsd - snap.costCommittedUsd).toFixed(6)),
        0,
      ),
    },
    today,
    providers,
  };
}

async function completeWithProvider(
  env: Env,
  provider: AiProviderId,
  model: string,
  req: AiCompletionRequest,
  neuronsUsedToday: number,
  freeNeuronLimit: number,
  allowPaid: boolean,
): Promise<AiCompletionResult> {
  const health = (await listProviderHealth(env)).find((p) => p.id === provider);
  if (!health?.ready) {
    throw new AiProviderDisabledError(
      `${provider} not ready (enabled/terms/secret). Confirm account eligibility and production terms before enabling.`,
    );
  }

  switch (provider) {
    case 'workers_ai':
      return runWorkersAiCompletion(env, req, {
        model,
        neuronsUsedToday,
        freeNeuronLimit,
        allowPaid,
      });
    case 'groq':
      return runOpenAiCompatibleCompletion({
        provider: 'groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: env.GROQ_API_KEY!.trim(),
        model,
        req,
      });
    case 'nvidia':
      return runOpenAiCompatibleCompletion({
        provider: 'nvidia',
        baseUrl: 'https://integrate.api.nvidia.com/v1',
        apiKey: env.NVIDIA_API_KEY!.trim(),
        model,
        req,
      });
    case 'openrouter':
      return runOpenAiCompatibleCompletion({
        provider: 'openrouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey: env.OPENROUTER_API_KEY!.trim(),
        model,
        req,
        extraHeaders: {
          'HTTP-Referer': env.SITE_PUBLIC_URL || 'https://taiwannc.com',
          'X-Title': 'TNC NEWS',
        },
      });
    case 'gemini':
      return runGeminiCompletion({
        apiKey: env.GEMINI_API_KEY!.trim(),
        model,
        req,
      });
    case 'ollama': {
      const base = (await getSetting(env, 'ollama_base_url', '')).trim();
      return runOpenAiCompatibleCompletion({
        provider: 'ollama',
        baseUrl: `${base.replace(/\/$/, '')}/v1`,
        apiKey: 'ollama',
        model,
        req,
      });
    }
    default:
      throw new AiProviderDisabledError(`Unknown provider ${provider}`);
  }
}

/**
 * Route a completion through the gateway with atomic free-tier reservation.
 * Never auto-escalates to paid spend while free_only_mode is on.
 */
export async function gatewayComplete(
  env: Env,
  req: AiCompletionRequest,
): Promise<AiCompletionResult> {
  const freeOnly = await isFreeOnlyMode(env);
  const allowPaid = !freeOnly;
  const primaryProvider = (await getSetting(
    env,
    'ai_primary_provider',
    'workers_ai',
  )) as AiProviderId;
  const primaryModel = await getSetting(env, 'ai_primary_model', '@cf/qwen/qwen3.8-27b');
  const fallbackModel = await getSetting(
    env,
    'ai_fallback_model',
    '@cf/meta/llama-4-scout-17b-16e-instruct',
  );
  const freeNeuronLimit = parseNumberSetting(
    await getSetting(env, 'workers_ai_daily_neuron_limit', String(WORKERS_AI_FREE_NEURONS_PER_DAY)),
    WORKERS_AI_FREE_NEURONS_PER_DAY,
  );

  // Conservative pre-reserve for Qwen-class edit (~800 in + 600 out tokens ≈ ~20 neurons for qwen rates,
  // but use higher buffer so concurrent calls don't overshoot free tier).
  const reserveNeurons = primaryProvider === 'workers_ai' ? 80 : 0;
  let reservation;
  try {
    reservation = await reserveQuota(env, {
      neurons: reserveNeurons,
      calls: 1,
      costUsd: 0,
    });
  } catch (error) {
    if (error instanceof AiQuotaPausedError) {
      await logUsage(env, {
        provider: primaryProvider,
        model: primaryModel,
        status: 'paused',
        promptTokens: 0,
        completionTokens: 0,
        neurons: 0,
        costUsd: 0,
        freeTier: true,
        errorMessage: error.message,
      });
      await bumpMetric(env, 'ai_quota_paused', 1);
    }
    throw error;
  }

  const snap = await getQuotaSnapshot(env);
  const neuronsUsedToday = snap.neuronsCommitted;
  const requestedModel = (req.model || primaryModel).trim();
  const attempts: Array<{ provider: AiProviderId; model: string }> = [
    { provider: primaryProvider, model: requestedModel },
  ];
  // Only auto-fallback when caller did not pin a specific model.
  if (
    !req.model &&
    primaryProvider === 'workers_ai' &&
    fallbackModel &&
    fallbackModel !== requestedModel
  ) {
    attempts.push({ provider: 'workers_ai', model: fallbackModel });
  }

  const errors: string[] = [];
  let committed = false;
  try {
    for (const attempt of attempts) {
      try {
        const result = await completeWithProvider(
          env,
          attempt.provider,
          attempt.model,
          req,
          neuronsUsedToday,
          freeNeuronLimit,
          allowPaid,
        );

        if (freeOnly && result.usage.costUsd > 0) {
          throw new AiQuotaPausedError(
            'Refusing paid AI completion while FREE_ONLY_MODE is enabled.',
          );
        }

        await commitReservation(env, reservation, {
          neurons: result.usage.neurons,
          calls: 1,
          costUsd: result.usage.costUsd,
        });
        committed = true;
        await logUsage(env, {
          provider: result.provider,
          model: result.model,
          status: 'success',
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          neurons: result.usage.neurons,
          costUsd: result.usage.costUsd,
          freeTier: result.usage.freeTier,
          reservationId: reservation.id,
        });
        return result;
      } catch (error) {
        if (error instanceof AiQuotaPausedError) throw error;
        errors.push(
          `${attempt.provider}/${attempt.model}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    await logUsage(env, {
      provider: primaryProvider,
      model: primaryModel,
      status: 'failed',
      promptTokens: 0,
      completionTokens: 0,
      neurons: 0,
      costUsd: 0,
      freeTier: true,
      reservationId: reservation.id,
      errorMessage: errors.join(' | ').slice(0, 500),
    });
    throw new Error(errors.join(' | ') || 'All AI providers failed');
  } finally {
    if (!committed) {
      try {
        await releaseReservation(env, reservation);
      } catch {
        /* ignore */
      }
    }
  }
}

export async function updateAiGatewaySettings(
  env: Env,
  patch: Record<string, string | boolean | number>,
): Promise<AiGatewayStatus> {
  const boolKeys = [
    'free_only_mode',
    'ai_pause_on_quota',
    'provider_workers_ai_enabled',
    'provider_workers_ai_terms_ok',
    'provider_groq_enabled',
    'provider_groq_terms_ok',
    'provider_nvidia_enabled',
    'provider_nvidia_terms_ok',
    'provider_openrouter_enabled',
    'provider_openrouter_terms_ok',
    'provider_gemini_enabled',
    'provider_gemini_terms_ok',
    'provider_ollama_enabled',
    'provider_ollama_terms_ok',
  ];
  const stringKeys = [
    'ai_primary_provider',
    'ai_primary_model',
    'ai_fallback_model',
    'ollama_base_url',
  ];
  const numberKeys = [
    'workers_ai_daily_neuron_limit',
    'ai_daily_limit',
    'ai_daily_cost_limit_usd',
  ];

  for (const [key, value] of Object.entries(patch)) {
    if (boolKeys.includes(key)) {
      await setSetting(env, key, value === true || value === 'true' ? 'true' : 'false');
    } else if (stringKeys.includes(key)) {
      await setSetting(env, key, String(value ?? ''));
    } else if (numberKeys.includes(key)) {
      // Preserve explicit 0.
      const n = Number(value);
      await setSetting(env, key, Number.isFinite(n) ? String(n) : '0');
    }
  }

  // Refresh today's quota limits from settings.
  const snap = await getQuotaSnapshot(env);
  await env.DB.prepare(
    `UPDATE ai_quota_day SET
       neurons_limit = ?,
       calls_limit = ?,
       cost_limit_usd = ?,
       updated_at = ?
     WHERE day = ?`,
  )
    .bind(
      parseNumberSetting(
        await getSetting(env, 'workers_ai_daily_neuron_limit', String(WORKERS_AI_FREE_NEURONS_PER_DAY)),
        WORKERS_AI_FREE_NEURONS_PER_DAY,
      ),
      parseNumberSetting(await getSetting(env, 'ai_daily_limit', '200'), 200),
      parseNumberSetting(await getSetting(env, 'ai_daily_cost_limit_usd', '0'), 0),
      nowIso(),
      snap.day,
    )
    .run();

  return getAiGatewayStatus(env);
}
