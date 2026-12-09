import { bumpMetric } from '../../db/metrics';
import { getSetting, setSetting } from '../../db/settings';
import type { Env } from '../../env';
import { newId, nowIso } from '../../http';
import {
  isPaidModelRoute,
  isWhitelistedFreeModel,
  listWhitelistedFreeModels,
} from './free-models';
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  estimateWorstCaseUsage,
  providerDefaultModels,
  TNC_WORKERS_AI_NEURON_CAP,
} from './pricing';
import { runGeminiCompletion } from './providers/gemini';
import { runOpenAiCompatibleCompletion } from './providers/openai-compatible';
import { runWorkersAiCompletion } from './providers/workers-ai';
import {
  getQuotaSnapshot,
  parseNumberSetting,
  reserveQuota,
  settleReservation,
  todayUtc,
} from './quota';
import {
  AiProviderCallError,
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
  const freeAccountOk =
    (await getSetting(env, `provider_${id}_free_account_ok`, 'false')) === 'true';
  const forbidPaidRoutes =
    (await getSetting(env, `provider_${id}_forbid_paid_routes`, 'true')) !== 'false';
  return { enabled, termsOk, freeAccountOk, forbidPaidRoutes };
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
        '完全停用（保護 Thuini 等共用帳號平台）。禁止消耗 Workers AI Neurons；請使用獨立免費 API。',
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
      freeCapable: false,
      notes: '獨立 NIM 介面。FREE_ONLY 白名單目前為空；啟用前須確認免費額度／授權與正式營運條款。',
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

  const usageMap = await providerUsageTodayMap(env);
  const out: ProviderHealth[] = [];
  for (const d of defs) {
    const flags = await providerFlags(env, d.id);
    // FREE_ONLY requires free-account confirmation + paid routes forbidden.
    // Workers AI stays non-ready unless explicitly enabled (isolation: keep off).
    const ready =
      flags.enabled &&
      flags.termsOk &&
      d.secretConfigured &&
      (d.freeCapable || !freeOnly) &&
      (!freeOnly || flags.freeAccountOk) &&
      (!freeOnly || flags.forbidPaidRoutes);
    const callLimit = parseNumberSetting(
      await getSetting(
        env,
        `provider_${d.id}_daily_call_limit`,
        d.id === 'workers_ai' ? '0' : '100',
      ),
      d.id === 'workers_ai' ? 0 : 100,
    );
    const u = usageMap.get(d.id) || {
      success: 0,
      failed: 0,
      paused: 0,
      promptTokens: 0,
      completionTokens: 0,
    };
    const callsUsed = u.success + u.failed;
    const callsRemaining = Math.max(callLimit - callsUsed, 0);
    const attempts = u.success + u.failed;
    const usageToday = {
      success: u.success,
      failed: u.failed,
      paused: u.paused,
      promptTokens: u.promptTokens,
      completionTokens: u.completionTokens,
      callsUsed,
      callLimit,
      callsRemaining,
      successRate: attempts ? Number(((u.success / attempts) * 100).toFixed(1)) : 0,
      healthScore: computeHealthScore({
        success: u.success,
        failed: u.failed,
        callsRemaining,
        callLimit,
        ready: ready && callsRemaining > 0,
      }),
    };
    out.push({
      id: d.id,
      label: PROVIDER_LABELS[d.id],
      enabled: flags.enabled,
      termsOk: flags.termsOk,
      freeAccountOk: flags.freeAccountOk,
      forbidPaidRoutes: flags.forbidPaidRoutes,
      secretConfigured: d.secretConfigured,
      freeCapable: d.freeCapable,
      ready: ready && (d.id === 'workers_ai' ? callLimit > 0 : true) && callsRemaining > 0,
      models: freeOnly
        ? listWhitelistedFreeModels(d.id).length
          ? listWhitelistedFreeModels(d.id)
          : providerDefaultModels(d.id).filter((m) => isWhitelistedFreeModel(d.id, m))
        : providerDefaultModels(d.id),
      notes: d.notes,
      usageToday,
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

async function providerUsageTodayMap(env: Env): Promise<Map<string, {
  success: number;
  failed: number;
  paused: number;
  promptTokens: number;
  completionTokens: number;
}>> {
  const day = todayUtc();
  const rows = await env.DB.prepare(
    `SELECT provider,
       SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success,
       SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
       SUM(CASE WHEN status = 'paused' THEN 1 ELSE 0 END) AS paused,
       SUM(prompt_tokens) AS prompt_tokens,
       SUM(completion_tokens) AS completion_tokens
     FROM ai_usage WHERE day = ?
     GROUP BY provider`,
  )
    .bind(day)
    .all<{
      provider: string;
      success: number | null;
      failed: number | null;
      paused: number | null;
      prompt_tokens: number | null;
      completion_tokens: number | null;
    }>();
  const map = new Map<string, {
    success: number;
    failed: number;
    paused: number;
    promptTokens: number;
    completionTokens: number;
  }>();
  for (const r of rows.results ?? []) {
    map.set(r.provider, {
      success: r.success || 0,
      failed: r.failed || 0,
      paused: r.paused || 0,
      promptTokens: r.prompt_tokens || 0,
      completionTokens: r.completion_tokens || 0,
    });
  }
  return map;
}

/** Model quality preference for Traditional Chinese news editing (higher = better). */
function modelQualityScore(provider: AiProviderId, model: string): number {
  const m = model.toLowerCase();
  if (provider === 'groq') {
    if (m.includes('gpt-oss-120b')) return 92;
    if (m.includes('gpt-oss-20b')) return 78;
    if (m.includes('70b')) return 90;
    if (m.includes('32b') || m.includes('qwen')) return 82;
    if (m.includes('8b')) return 72;
    return 65;
  }
  if (provider === 'gemini') {
    if (m.includes('3.5-flash-lite') || m.includes('flash-lite-latest')) return 88;
    if (m.includes('3.8-flash') || m.includes('flash-latest')) return 84;
    if (m.includes('flash-lite')) return 70;
    if (m.includes('flash')) return 80;
    return 75;
  }
  if (provider === 'openrouter') {
    if (m.includes('nemotron-3-ultra')) return 90;
    if (m.includes('flint')) return 82;
    if (m.includes('gemma-4')) return 85;
    if (m.includes('70b')) return 88;
    if (m.includes('30b') || m.includes('32b')) return 80;
    return 68;
  }
  if (provider === 'ollama') return 60;
  return 40;
}

/** Lower is faster (ms estimate) for FREE_ONLY routing preference. */
function providerLatencyPrefMs(provider: AiProviderId): number {
  switch (provider) {
    case 'groq':
      return 350;
    case 'gemini':
      return 700;
    case 'openrouter':
      return 1100;
    case 'ollama':
      return 1500;
    default:
      return 2000;
  }
}

function computeHealthScore(opts: {
  success: number;
  failed: number;
  callsRemaining: number;
  callLimit: number;
  ready: boolean;
}): number {
  if (!opts.ready || opts.callLimit <= 0) return 0;
  const attempts = opts.success + opts.failed;
  const successRate = attempts ? opts.success / attempts : 0.85;
  const remainingRatio = opts.callsRemaining / Math.max(opts.callLimit, 1);
  return Math.round(Math.min(100, Math.max(0, successRate * 55 + remainingRatio * 45)));
}

export async function getAiGatewayStatus(env: Env): Promise<AiGatewayStatus> {
  const snap = await getQuotaSnapshot(env);
  const providers = await listProviderHealth(env);
  const today = await todayUsageStats(env);
  const workersBackupOnly = (await getSetting(env, 'workers_ai_backup_only', 'true')) !== 'false';
  return {
    freeOnlyMode: await isFreeOnlyMode(env),
    primaryProvider: (await getSetting(env, 'ai_primary_provider', 'groq')) as AiProviderId,
    primaryModel: await getSetting(env, 'ai_primary_model', 'openai/gpt-oss-120b'),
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
    case 'groq': {
      const forbidPaid =
        (await getSetting(env, 'provider_groq_forbid_paid_routes', 'true')) !== 'false';
      if (forbidPaid && isPaidModelRoute('groq', model)) {
        throw new AiProviderDisabledError(`Groq paid route blocked: ${model}`);
      }
      return runOpenAiCompatibleCompletion({
        provider: 'groq',
        baseUrl: 'https://api.groq.com/openai/v1',
        apiKey: env.GROQ_API_KEY!.trim(),
        model,
        req,
      });
    }
    case 'nvidia': {
      const forbidPaid =
        (await getSetting(env, 'provider_nvidia_forbid_paid_routes', 'true')) !== 'false';
      if (forbidPaid && isPaidModelRoute('nvidia', model)) {
        throw new AiProviderDisabledError(`NVIDIA paid route blocked: ${model}`);
      }
      return runOpenAiCompatibleCompletion({
        provider: 'nvidia',
        baseUrl: 'https://integrate.api.nvidia.com/v1',
        apiKey: env.NVIDIA_API_KEY!.trim(),
        model,
        req,
      });
    }
    case 'openrouter': {
      const forbidPaid =
        (await getSetting(env, 'provider_openrouter_forbid_paid_routes', 'true')) !== 'false';
      if (forbidPaid && isPaidModelRoute('openrouter', model)) {
        throw new AiProviderDisabledError(
          `OpenRouter paid route blocked: ${model}. Use a :free model only.`,
        );
      }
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
        // Refuse provider-side paid fallbacks when free-only routing is required.
        extraBody: forbidPaid
          ? { provider: { allow_fallbacks: false, require_parameters: false } }
          : undefined,
      });
    }
    case 'gemini': {
      const forbidPaid =
        (await getSetting(env, 'provider_gemini_forbid_paid_routes', 'true')) !== 'false';
      if (forbidPaid && isPaidModelRoute('gemini', model)) {
        throw new AiProviderDisabledError(`Gemini paid route blocked: ${model}`);
      }
      return runGeminiCompletion({
        apiKey: env.GEMINI_API_KEY!.trim(),
        model,
        req,
      });
    }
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
 * FREE_ONLY: validate cost/neuron worst-case BEFORE any provider call; never reject after paid spend.
 */
export async function gatewayComplete(
  env: Env,
  req: AiCompletionRequest,
): Promise<AiCompletionResult> {
  const freeOnly = await isFreeOnlyMode(env);
  const allowPaid = !freeOnly;
  const primaryProvider = (await getSetting(env, 'ai_primary_provider', 'groq')) as AiProviderId;
  const primaryModel = await getSetting(env, 'ai_primary_model', 'openai/gpt-oss-120b');
  const fallbackModel = await getSetting(env, 'ai_fallback_model', '@cf/qwen/qwen3.8-27b');
  const workersBackupOnly = (await getSetting(env, 'workers_ai_backup_only', 'true')) !== 'false';
  const freeNeuronLimit = Math.min(
    TNC_WORKERS_AI_NEURON_CAP,
    parseNumberSetting(
      await getSetting(env, 'workers_ai_daily_neuron_limit', String(TNC_WORKERS_AI_NEURON_CAP)),
      TNC_WORKERS_AI_NEURON_CAP,
    ),
  );
  const maxTokens = Math.max(1, req.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS);
  const promptText = req.messages.map((m) => m.content).join('\n');

  const health = await listProviderHealth(env);
  // Workers AI is fully disabled for shared-account isolation unless explicitly enabled.
  const workersAllowed =
    !workersBackupOnly &&
    freeNeuronLimit > 0 &&
    (health.find((p) => p.id === 'workers_ai')?.enabled ?? false);
  const readyIndependent = health.filter((p) => p.id !== 'workers_ai' && p.ready);

  const attempts: Array<{ provider: AiProviderId; model: string; score: number }> = [];
  const pushAttempt = (provider: AiProviderId, model: string, baseBoost = 0) => {
    const trimmed = model.trim();
    if (!trimmed) return;
    if (attempts.some((a) => a.provider === provider && a.model === trimmed)) return;
    if (freeOnly && !isWhitelistedFreeModel(provider, trimmed)) return;
    if (freeOnly && isPaidModelRoute(provider, trimmed)) return;
    if (provider === 'workers_ai' && !workersAllowed) return;
    const pHealth = health.find((h) => h.id === provider);
    if (!pHealth?.ready) return;
    const remaining = pHealth.usageToday?.callsRemaining ?? 0;
    if (remaining <= 0) return;
    const quality = modelQualityScore(provider, trimmed);
    const latency = providerLatencyPrefMs(provider);
    const healthScore = pHealth.usageToday?.healthScore ?? 50;
    // Smart FREE_ONLY score: remaining quota + quality + health − latency penalty.
    const score =
      baseBoost +
      remaining * 1.2 +
      quality * 0.9 +
      healthScore * 0.8 -
      latency / 40;
    attempts.push({ provider, model: trimmed, score });
  };

  const routingMode = await getSetting(env, 'ai_routing_mode', 'smart_free');

  if (req.model && primaryProvider) {
    pushAttempt(primaryProvider, req.model, 40);
  } else {
    if (primaryProvider !== 'workers_ai') {
      pushAttempt(
        primaryProvider,
        providerDefaultModel(primaryProvider, primaryModel),
        routingMode === 'smart_free' ? 15 : 50,
      );
    }
    for (const p of readyIndependent) {
      const model =
        p.id === primaryProvider
          ? providerDefaultModel(p.id, primaryModel)
          : providerDefaultModel(p.id, p.models[0] || '');
      pushAttempt(p.id, model);
    }
    // Workers AI never auto-selected while backup_only/isolation keeps it off.
    if (workersAllowed) {
      const model = fallbackModel.startsWith('@cf/') ? fallbackModel : '@cf/qwen/qwen3.8-27b';
      pushAttempt('workers_ai', model, -100);
    }
  }

  attempts.sort((a, b) => b.score - a.score);

  if (!attempts.length) {
    throw new AiQuotaPausedError(
      freeOnly
        ? 'No ready free AI provider with remaining quota. Confirm free-account + secrets for Groq/Gemini/OpenRouter. Workers AI stays disabled. Queue retained; no paid spend.'
        : 'No ready AI provider. Queue retained.',
    );
  }

  const errors: string[] = [];
  let quotaPaused: AiQuotaPausedError | null = null;

  for (const attempt of attempts) {
    // Snapshot immediately before preflight so concurrent commits are visible.
    const snap = await getQuotaSnapshot(env);
    const neuronsAlreadyCounted = snap.neuronsReserved + snap.neuronsCommitted;

    const worst = estimateWorstCaseUsage({
      provider: attempt.provider,
      model: attempt.model,
      promptText,
      maxTokens,
      neuronsAlreadyCounted,
      freeNeuronLimit,
      allowPaid,
    });

    // HARD STOP before any API / Workers AI binding call.
    if (freeOnly && worst.wouldIncurPaidSpend) {
      quotaPaused = new AiQuotaPausedError(
        `Preflight blocked ${attempt.provider}/${attempt.model}: worst-case ${worst.neurons.toFixed(2)} Neurons ` +
          `(prompt≈${worst.promptTokens}, max_out=${worst.maxOutputTokens}) would exceed free TNC cap ` +
          `${freeNeuronLimit} or incur paid spend. Queue retained; no API call made.`,
      );
      await logUsage(env, {
        provider: attempt.provider,
        model: attempt.model,
        status: 'paused',
        promptTokens: worst.promptTokens,
        completionTokens: 0,
        neurons: 0,
        costUsd: 0,
        freeTier: true,
        errorMessage: quotaPaused.message,
      });
      await bumpMetric(env, 'ai_quota_paused', 1);
      break;
    }

    if (freeOnly && !isWhitelistedFreeModel(attempt.provider, attempt.model)) {
      errors.push(`${attempt.provider}/${attempt.model}: not on FREE_ONLY whitelist`);
      continue;
    }
    if (freeOnly && isPaidModelRoute(attempt.provider, attempt.model)) {
      errors.push(`${attempt.provider}/${attempt.model}: paid route forbidden`);
      continue;
    }

    let reservation;
    try {
      reservation = await reserveQuota(env, {
        neurons: worst.neurons,
        calls: 1,
        costUsd: freeOnly ? 0 : worst.billableUsd,
      });
    } catch (error) {
      if (error instanceof AiQuotaPausedError) {
        quotaPaused = error;
        await logUsage(env, {
          provider: attempt.provider,
          model: attempt.model,
          status: 'paused',
          promptTokens: worst.promptTokens,
          completionTokens: 0,
          neurons: 0,
          costUsd: 0,
          freeTier: true,
          errorMessage: error.message,
        });
        await bumpMetric(env, 'ai_quota_paused', 1);
        break;
      }
      throw error;
    }

    try {
      const liveSnap = await getQuotaSnapshot(env);
      const result = await completeWithProvider(
        env,
        attempt.provider,
        attempt.model,
        { ...req, maxTokens },
        liveSnap.neuronsCommitted,
        freeNeuronLimit,
        allowPaid,
      );

      // Defense-in-depth only: preflight should already prevent paid results.
      // If a provider still reports billable cost under FREE_ONLY, commit spent usage and pause.
      if (freeOnly && result.usage.costUsd > 0) {
        await settleReservation(env, reservation, {
          neurons: result.usage.neurons,
          calls: 1,
          costUsd: 0,
        });
        await logUsage(env, {
          provider: result.provider,
          model: result.model,
          status: 'failed',
          promptTokens: result.usage.promptTokens,
          completionTokens: result.usage.completionTokens,
          neurons: result.usage.neurons,
          costUsd: result.usage.costUsd,
          freeTier: false,
          reservationId: reservation.id,
          errorMessage: 'Unexpected billable usage under FREE_ONLY; committed actual spend and paused',
        });
        await bumpMetric(env, 'ai_quota_paused', 1);
        throw new AiQuotaPausedError(
          'Unexpected billable AI usage under FREE_ONLY_MODE after call; usage recorded; queue paused.',
        );
      }

      await settleReservation(env, reservation, {
        neurons: result.usage.neurons,
        calls: 1,
        costUsd: result.usage.costUsd,
      });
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

      const callUsage =
        error instanceof AiProviderCallError && error.usage ? error.usage : undefined;
      const hasKnownUsage =
        callUsage &&
        (callUsage.neurons > 0 || callUsage.promptTokens > 0 || callUsage.completionTokens > 0);

      // After a provider invoke, unknown usage must conservatively consume the reserved worst-case.
      const settle = await settleReservation(
        env,
        reservation,
        hasKnownUsage
          ? {
              neurons: callUsage.neurons,
              calls: 1,
              costUsd: freeOnly ? 0 : callUsage.costUsd,
            }
          : null,
        hasKnownUsage ? undefined : { unknownAfterCall: true },
      );

      await logUsage(env, {
        provider: attempt.provider,
        model: attempt.model,
        status: 'failed',
        promptTokens: callUsage?.promptTokens || (settle === 'committed_conservative' ? worst.promptTokens : 0),
        completionTokens:
          callUsage?.completionTokens ||
          (settle === 'committed_conservative' ? worst.maxOutputTokens : 0),
        neurons:
          callUsage?.neurons ||
          (settle === 'committed_conservative' ? reservation.neurons : 0),
        costUsd: callUsage?.costUsd || 0,
        freeTier: callUsage?.freeTier ?? true,
        reservationId: reservation.id,
        errorMessage: [
          error instanceof Error ? error.message : String(error),
          settle === 'committed_conservative' ? '[conservative_reserved_usage]' : '',
        ]
          .filter(Boolean)
          .join(' ')
          .slice(0, 500),
      });

      errors.push(
        `${attempt.provider}/${attempt.model}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (quotaPaused) throw quotaPaused;

  if (errors.every((e) => /cap|paused|not ready|No ready|whitelist|Preflight/i.test(e))) {
    throw new AiQuotaPausedError(errors.join(' | ') || 'AI free quota paused');
  }
  throw new Error(errors.join(' | ') || 'All AI providers failed');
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
    'provider_workers_ai_free_account_ok',
    'provider_workers_ai_forbid_paid_routes',
    'provider_groq_enabled',
    'provider_groq_terms_ok',
    'provider_groq_free_account_ok',
    'provider_groq_forbid_paid_routes',
    'provider_nvidia_enabled',
    'provider_nvidia_terms_ok',
    'provider_nvidia_free_account_ok',
    'provider_nvidia_forbid_paid_routes',
    'provider_openrouter_enabled',
    'provider_openrouter_terms_ok',
    'provider_openrouter_free_account_ok',
    'provider_openrouter_forbid_paid_routes',
    'provider_gemini_enabled',
    'provider_gemini_terms_ok',
    'provider_gemini_free_account_ok',
    'provider_gemini_forbid_paid_routes',
    'provider_ollama_enabled',
    'provider_ollama_terms_ok',
    'provider_ollama_free_account_ok',
    'provider_ollama_forbid_paid_routes',
  ];
  const stringKeys = [
    'ai_primary_provider',
    'ai_primary_model',
    'ai_fallback_model',
    'ollama_base_url',
    'ai_routing_mode',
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
    'provider_groq_daily_call_limit',
    'provider_gemini_daily_call_limit',
    'provider_openrouter_daily_call_limit',
    'provider_ollama_daily_call_limit',
    'provider_nvidia_daily_call_limit',
    'provider_workers_ai_daily_call_limit',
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
