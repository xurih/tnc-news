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
    `SELECT id, name, enabled, kind, last_success_at, last_error, fail_count, poll_minutes, feed_url
     FROM sources ORDER BY enabled DESC, name ASC`,
  ).all();
  const nextAt = await getSetting(env, 'next_pipeline_at', '');
  const lastRunAt = await getSetting(env, 'last_pipeline_run_at', '');
  const lastStatus = await getSetting(env, 'last_pipeline_status', '');
  const aiDay = await getSetting(env, 'ai_calls_day', '');
  const aiUsed =
    aiDay === todayKey() ? Number(await getSetting(env, 'ai_calls_today', '0')) || 0 : 0;
  const aiLimit = Number(await getSetting(env, 'ai_daily_limit', '200')) || 200;
  const threadsUsed =
    (await getSetting(env, 'threads_posts_day', '')) === todayKey()
      ? Number(await getSetting(env, 'threads_posts_today', '0')) || 0
      : 0;
  const threadsLimit = Number(await getSetting(env, 'threads_daily_limit', '50')) || 50;

  return {
    today: {
      collected: metrics.collected || 0,
      aiEdited: metrics.ai_edited || 0,
      published: metrics.published || 0,
      threadsPosted: metrics.threads_posted || 0,
      deduped: metrics.deduped || 0,
      failed: metrics.failed || 0,
    },
    quotas: {
      aiUsed,
      aiLimit,
      aiRemaining: Math.max(aiLimit - aiUsed, 0),
      threadsUsed,
      threadsLimit,
      threadsRemaining: Math.max(threadsLimit - threadsUsed, 0),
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
    sources: sources.results ?? [],
  };
}
