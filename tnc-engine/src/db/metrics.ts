import type { Env } from '../env';
import { getAiGatewayStatus } from '../services/ai-gateway';
import { parseNumberSetting } from '../services/ai-gateway/quota';
import { getSetting } from './settings';

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function bumpMetric(env: Env, key: string, by = 1): Promise<void> {
  const day = todayKey();
  await env.DB.prepare(
    `INSERT INTO metric_daily (day, key, value) VALUES (?, ?, ?)
     ON CONFLICT(day, key) DO UPDATE SET value = value + excluded.value`,
  )
    .bind(day, key, by)
    .run();
}

export async function getTodayMetrics(env: Env): Promise<Record<string, number>> {
  const day = todayKey();
  const res = await env.DB.prepare('SELECT key, value FROM metric_daily WHERE day = ?')
    .bind(day)
    .all<{ key: string; value: number }>();
  const out: Record<string, number> = {};
  for (const row of res.results ?? []) out[row.key] = row.value;
  return out;
}

export async function getOpsSnapshot(env: Env): Promise<Record<string, unknown>> {
  const metrics = await getTodayMetrics(env);
  const sources = await env.DB.prepare(
    `SELECT id, name, enabled, kind, last_success_at, last_error, fail_count, poll_minutes,
            feed_url, reuse_policy, sector, next_poll_at, retry_max
     FROM sources ORDER BY enabled DESC, name ASC`,
  ).all();
  const sourceCounts = await env.DB.prepare(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled,
       SUM(CASE WHEN enabled = 1 AND sector = 'local' THEN 1 ELSE 0 END) AS local_enabled,
       SUM(CASE WHEN enabled = 1 AND reuse_policy = 'ogdl' THEN 1 ELSE 0 END) AS ogdl_enabled,
       SUM(CASE WHEN enabled = 1 AND reuse_policy = 'headline_only' THEN 1 ELSE 0 END) AS reference_enabled
     FROM sources`,
  ).first<{
    total: number;
    enabled: number;
    local_enabled: number;
    ogdl_enabled: number;
    reference_enabled: number;
  }>();

  const nextAt = await getSetting(env, 'next_pipeline_at', '');
  const lastRunAt = await getSetting(env, 'last_pipeline_run_at', '');
  const lastStatus = await getSetting(env, 'last_pipeline_status', '');
  const gateway = await getAiGatewayStatus(env);
  const aiUsed = gateway.quota.callsCommitted;
  const aiLimit = gateway.quota.callsLimit;
  const aiCostUsed = gateway.quota.costCommittedUsd;
  const aiCostLimit = gateway.quota.costLimitUsd;
  const threadsUsed =
    (await getSetting(env, 'threads_posts_day', '')) === todayKey()
      ? parseNumberSetting(await getSetting(env, 'threads_posts_today', '0'), 0)
      : 0;
  const threadsLimit = parseNumberSetting(await getSetting(env, 'threads_daily_limit', '50'), 50);
  const threadsMinInterval = parseNumberSetting(
    await getSetting(env, 'threads_min_interval_sec', '120'),
    120,
  );
  const facebookUsed =
    (await getSetting(env, 'facebook_posts_day', '')) === todayKey()
      ? parseNumberSetting(await getSetting(env, 'facebook_posts_today', '0'), 0)
      : 0;
  const facebookLimit = parseNumberSetting(await getSetting(env, 'facebook_daily_limit', '50'), 50);
  const facebookMinInterval = parseNumberSetting(
    await getSetting(env, 'facebook_min_interval_sec', '120'),
    120,
  );

  return {
    today: {
      collected: metrics.collected || 0,
      testCollected: metrics.test_collected || 0,
      aiEdited: metrics.ai_edited || 0,
      templateEdited: metrics.template_edited || 0,
      aiFailed: metrics.ai_failed || 0,
      aiPaused: metrics.ai_quota_paused || 0,
      published: metrics.published || 0,
      testPublished: metrics.test_published || 0,
      threadsPosted: metrics.threads_posted || 0,
      facebookPosted: metrics.facebook_posted || 0,
      deduped: metrics.deduped || 0,
      failed: metrics.failed || 0,
      staleSkipped: metrics.stale_skipped || 0,
      unverifiedHeld: metrics.unverified_held || 0,
      aiPromptTokens: gateway.today.promptTokens,
      aiCompletionTokens: gateway.today.completionTokens,
      aiNeurons: gateway.today.neurons,
      aiSuccessRate: gateway.today.successRate,
    },
    quotas: {
      aiUsed,
      aiLimit,
      aiRemaining: gateway.quota.callsRemaining,
      aiCostUsdToday: aiCostUsed,
      aiCostLimitUsd: aiCostLimit,
      aiCostRemainingUsd: gateway.quota.costRemainingUsd,
      aiNeuronsUsed: gateway.quota.neuronsCommitted,
      aiNeuronsLimit: gateway.quota.neuronsLimit,
      aiNeuronsRemaining: gateway.quota.neuronsRemaining,
      freeOnlyMode: gateway.freeOnlyMode,
      threadsUsed,
      threadsLimit,
      threadsRemaining: Math.max(threadsLimit - threadsUsed, 0),
      threadsMinIntervalSec: threadsMinInterval,
      facebookUsed,
      facebookLimit,
      facebookRemaining: Math.max(facebookLimit - facebookUsed, 0),
      facebookMinIntervalSec: facebookMinInterval,
    },
    aiGateway: gateway,
    schedule: {
      nextPipelineAt: nextAt || null,
      lastPipelineRunAt: lastRunAt || null,
      lastPipelineStatus: lastStatus || null,
      collectIntervalMinutes: parseNumberSetting(
        await getSetting(env, 'collect_interval_minutes', '5'),
        5,
      ),
      autoCollectEnabled: (await getSetting(env, 'auto_collect_enabled', 'false')) === 'true',
      autoPublishMaster: (await getSetting(env, 'auto_publish_master', 'false')) === 'true',
      pipelineTestMode: (await getSetting(env, 'pipeline_test_mode', 'true')) === 'true',
      scheduledPublishEnabled: (await getSetting(env, 'scheduled_publish_enabled', 'false')) === 'true',
    },
    sourceCounts: sourceCounts || {},
    sources: sources.results ?? [],
  };
}
