import { bumpMetric } from '../../db/metrics';
import { getSetting, setSetting } from '../../db/settings';
import type { Env } from '../../env';
import { newId, nowIso } from '../../http';
import { providerDefaultModels, TNC_WORKERS_AI_NEURON_CAP } from './pricing';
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
  // Workers AI is OFF by default so TNC does not consume the shared account neuron pool.
  const enabled =
    (await getSetting(env, `provider_${id}_enabled`, 'false')) === 'true';
  const termsOk = (await getSetting(env, `provider_${id}_terms_ok`, 'false')) === 'true';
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
      notes:
        '預設停用。僅可作備援；TNC 硬上限 1,500 Neurons／日，達上限立即停止，避免影響同帳號其他平台。',
    },
    {
      id: 'groq',
      secretConfigured: secretPresent(env.GROQ_API_KEY),
      freeCapable: true,
      notes:
        '優先獨立免費 API（預設主供應商）。須確認商業營運條款／模型授權後啟用。禁止多帳號規避限制。',
    },
    {
      id: 'nvidia',
      secretConfigured: secretPresent(env.NVIDIA_API_KEY),
      freeCapable: true,
      notes: '獨立 NIM 介面。啟用前須確認授權與正式營運條款。',
    },
    {
      id: 'openrouter',
      secretConfigured: secretPresent(env.OPENROUTER_API_KEY),
      freeCapable: true,
      notes: '獨立 OpenRouter 介面。僅使用條款允許的免費路由；禁止自動轉付費。',
    },
    {
      id: 'gemini',
      secretConfigured: secretPresent(env.GEMINI_API_KEY),
      freeCapable: true,
      notes: '獨立 Gemini 介面。啟用前須確認免費額度與商業營運條款。',
    },
    {
      id: 'ollama',
      secretConfigured: Boolean(ollamaUrl),
      freeCapable: true,
      notes: '自架 Ollama（零 Cloudflare AI 成本）。設定 ollama_base_url 並確認條款後啟用。',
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
  const workersBackupOnly = (await getSetting(env, 'workers_ai_backup_only', 'true')) !== 'false';
  return {
    freeOnlyMode: await isFreeOnlyMode(env),
    primaryProvider: (await getSetting(env, 'ai_primary_provider', 'groq')) as AiProviderId,
    primaryModel: await getSetting(env, 'ai_primary_model', 'llama-3.1-8b-instant'),
    fallbackModel: await getSetting(env, 'ai_fallback_model', '@cf/qwen/qwen3.8-27b'),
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
    isolation: {
      workersAiBackupOnly: workersBackupOnly,
      tncWorkersAiNeuronCap: TNC_WORKERS_AI_NEURON_CAP,
      accountIsolationMode: (await getSetting(env, 'account_isolation_mode', 'true')) !== 'false',
    },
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

function providerDefaultModel(id: AiProviderId, configured: string): string {
  if (configured) return configured;
  return providerDefaultModels(id)[0] || configured;
}

/**
 * Route a completion through the gateway with atomic free-tier reservation.
 * Prefer independent free APIs; Workers AI is backup-only and hard-capped at 1500 neurons.
 * Never auto-escalates to paid spend while free_only_mode is on.
 */
export async function gatewayComplete(
  env: Env,
  req: AiCompletionRequest,
): Promise<AiCompletionResult> {
  const freeOnly = await isFreeOnlyMode(env);
  const allowPaid = !freeOnly;
  const primaryProvider = (await getSetting(env, 'ai_primary_provider', 'groq')) as AiProviderId;
  const primaryModel = await getSetting(env, 'ai_primary_model', 'llama-3.1-8b-instant');
  const fallbackModel = await getSetting(env, 'ai_fallback_model', '@cf/qwen/qwen3.8-27b');
  const workersBackupOnly = (await getSetting(env, 'workers_ai_backup_only', 'true')) !== 'false';
  const freeNeuronLimit = Math.min(
    TNC_WORKERS_AI_NEURON_CAP,
    parseNumberSetting(
      await getSetting(env, 'workers_ai_daily_neuron_limit', String(TNC_WORKERS_AI_NEURON_CAP)),
      TNC_WORKERS_AI_NEURON_CAP,
    ),
  );

  const health = await listProviderHealth(env);
  const readyIndependent = health.filter((p) => p.id !== 'workers_ai' && p.ready);
  const workersReady = health.find((p) => p.id === 'workers_ai')?.ready;

  const attempts: Array<{ provider: AiProviderId; model: string }> = [];
  if (req.model && primaryProvider) {
    attempts.push({ provider: primaryProvider, model: req.model.trim() });
  } else {
    // Prefer configured primary if it is an independent ready provider.
    if (primaryProvider !== 'workers_ai') {
      const primaryHealth = health.find((p) => p.id === primaryProvider);
      if (primaryHealth?.ready) {
        attempts.push({
          provider: primaryProvider,
          model: providerDefaultModel(primaryProvider, primaryModel),
        });
      }
    }
    for (const p of readyIndependent) {
      if (attempts.some((a) => a.provider === p.id)) continue;
      attempts.push({ provider: p.id, model: providerDefaultModel(p.id, p.models[0] || '') });
    }
    // Workers AI only when explicitly enabled: last-resort backup under TNC 1,500 Neuron cap.
    if (workersReady && freeNeuronLimit > 0) {
      const asBackup = workersBackupOnly || primaryProvider !== 'workers_ai';
      const model = fallbackModel.startsWith('@cf/') ? fallbackModel : '@cf/qwen/qwen3.8-27b';
      if (asBackup || attempts.length === 0) {
        attempts.push({ provider: 'workers_ai', model });
      }
    }
  }

  if (!attempts.length) {
    throw new AiQuotaPausedError(
      'No ready free AI provider. Configure an independent free API (Groq/Gemini/OpenRouter/Ollama) with terms confirmed, or enable Workers AI backup within the 1,500 Neuron TNC cap. Queue retained; no paid spend.',
    );
  }

  const willUseWorkers = attempts.some((a) => a.provider === 'workers_ai');
  const reserveNeurons = willUseWorkers ? 40 : 0;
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
        provider: attempts[0].provider,
        model: attempts[0].model,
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
  if (willUseWorkers && neuronsUsedToday >= freeNeuronLimit) {
    await releaseReservation(env, reservation);
    throw new AiQuotaPausedError(
      `TNC Workers AI backup neuron cap reached (${neuronsUsedToday}/${freeNeuronLimit}). Inference stopped to protect shared account quotas.`,
    );
  }

  const errors: string[] = [];
  let committed = false;
  try {
    for (const attempt of attempts) {
      try {
        if (attempt.provider === 'workers_ai' && neuronsUsedToday >= freeNeuronLimit) {
          throw new AiQuotaPausedError(
            `TNC Workers AI neuron cap ${freeNeuronLimit} reached; skipping Workers AI backup.`,
          );
        }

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

        // Hard stop if this Workers AI call would exceed TNC isolation cap.
        if (
          attempt.provider === 'workers_ai' &&
          neuronsUsedToday + result.usage.neurons > freeNeuronLimit
        ) {
          throw new AiQuotaPausedError(
            `Workers AI call would exceed TNC cap ${freeNeuronLimit} neurons; not committing. Queue retained.`,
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
        if (error instanceof AiQuotaPausedError && attempt.provider !== 'workers_ai') throw error;
        errors.push(
          `${attempt.provider}/${attempt.model}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    await logUsage(env, {
      provider: attempts[0].provider,
      model: attempts[0].model,
      status: 'failed',
      promptTokens: 0,
      completionTokens: 0,
      neurons: 0,
      costUsd: 0,
      freeTier: true,
      reservationId: reservation.id,
      errorMessage: errors.join(' | ').slice(0, 500),
    });
    // If only failures are missing providers / caps, pause the queue instead of template-noise.
    if (errors.every((e) => /cap|paused|not ready|No ready/i.test(e))) {
      throw new AiQuotaPausedError(errors.join(' | '));
    }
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
    'workers_ai_backup_only',
    'account_isolation_mode',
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
    'collect_sources_per_tick',
    'collect_concurrency',
    'collect_source_retry_max',
    'pipeline_items_per_run',
    'd1_statements_soft_limit_per_run',
    'queue_jobs_per_tick',
    'cron_min_interval_sec',
  ];

  for (const [key, value] of Object.entries(patch)) {
    if (boolKeys.includes(key)) {
      await setSetting(env, key, value === true || value === 'true' ? 'true' : 'false');
    } else if (stringKeys.includes(key)) {
      await setSetting(env, key, String(value ?? ''));
    } else if (numberKeys.includes(key)) {
      const n = Number(value);
      let stored = Number.isFinite(n) ? String(n) : '0';
      if (key === 'workers_ai_daily_neuron_limit') {
        stored = String(Math.min(Math.max(0, Number(stored) || 0), TNC_WORKERS_AI_NEURON_CAP));
      }
      await setSetting(env, key, stored);
    }
  }

  // Refresh today's quota limits from settings (neurons hard-capped for account isolation).
  const snap = await getQuotaSnapshot(env);
  const neuronLimit = Math.min(
    TNC_WORKERS_AI_NEURON_CAP,
    parseNumberSetting(
      await getSetting(env, 'workers_ai_daily_neuron_limit', String(TNC_WORKERS_AI_NEURON_CAP)),
      TNC_WORKERS_AI_NEURON_CAP,
    ),
  );
  await env.DB.prepare(
    `UPDATE ai_quota_day SET
       neurons_limit = ?,
       calls_limit = ?,
       cost_limit_usd = ?,
       updated_at = ?
     WHERE day = ?`,
  )
    .bind(
      neuronLimit,
      parseNumberSetting(await getSetting(env, 'ai_daily_limit', '200'), 200),
      parseNumberSetting(await getSetting(env, 'ai_daily_cost_limit_usd', '0'), 0),
      nowIso(),
      snap.day,
    )
    .run();

  return getAiGatewayStatus(env);
}
