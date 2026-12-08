import type { Env } from '../env';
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
  const aiDay = await getSetting(env, 'ai_calls_day', '');
  const aiUsed =
    aiDay === todayKey() ? Number(await getSetting(env, 'ai_calls_today', '0')) || 0 : 0;
  const aiLimit = Number(await getSetting(env, 'ai_daily_limit', '200')) || 200;
  const costDay = await getSetting(env, 'ai_cost_day', '');
  const aiCostUsed =
    costDay === todayKey() ? Number(await getSetting(env, 'ai_cost_usd_today', '0')) || 0 : 0;
  const aiCostLimit = Number(await getSetting(env, 'ai_daily_cost_limit_usd', '5')) || 5;
  const threadsUsed =
    (await getSetting(env, 'threads_posts_day', '')) === todayKey()
      ? Number(await getSetting(env, 'threads_posts_today', '0')) || 0
      : 0;
  const threadsLimit = Number(await getSetting(env, 'threads_daily_limit', '50')) || 50;
  const threadsMinInterval = Number(await getSetting(env, 'threads_min_interval_sec', '120')) || 120;

  return {
    today: {
      collected: metrics.collected || 0,
      testCollected: metrics.test_collected || 0,
      aiEdited: metrics.ai_edited || 0,
      templateEdited: metrics.template_edited || 0,
      aiFailed: metrics.ai_failed || 0,
      published: metrics.published || 0,
      testPublished: metrics.test_published || 0,
      threadsPosted: metrics.threads_posted || 0,
      deduped: metrics.deduped || 0,
      failed: metrics.failed || 0,
      staleSkipped: metrics.stale_skipped || 0,
      unverifiedHeld: metrics.unverified_held || 0,
    },
    quotas: {
      aiUsed,
      aiLimit,
      aiRemaining: Math.max(aiLimit - aiUsed, 0),
      aiCostUsdToday: aiCostUsed,
      aiCostLimitUsd: aiCostLimit,
      aiCostRemainingUsd: Math.max(Number((aiCostLimit - aiCostUsed).toFixed(4)), 0),
      threadsUsed,
      threadsLimit,
      threadsRemaining: Math.max(threadsLimit - threadsUsed, 0),
      threadsMinIntervalSec: threadsMinInterval,
    },
    schedule: {
      nextPipelineAt: nextAt || null,
      lastPipelineRunAt: lastRunAt || null,
      lastPipelineStatus: lastStatus || null,
      collectIntervalMinutes: Number(await getSetting(env, 'collect_interval_minutes', '5')) || 5,
      autoCollectEnabled: (await getSetting(env, 'auto_collect_enabled', 'false')) === 'true',
      autoPublishMaster: (await getSetting(env, 'auto_publish_master', 'false')) === 'true',
      pipelineTestMode: (await getSetting(env, 'pipeline_test_mode', 'true')) === 'true',
      scheduledPublishEnabled: (await getSetting(env, 'scheduled_publish_enabled', 'false')) === 'true',
    },
    sourceCounts: sourceCounts || {},
    sources: sources.results ?? [],
  };
}
