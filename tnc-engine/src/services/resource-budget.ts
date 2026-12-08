import { getSetting, setSetting } from '../db/settings';
import type { Env } from '../env';
import { nowIso } from '../http';
import { parseNumberSetting, todayUtc } from './ai-gateway/quota';

/**
 * Soft per-run budgets so TNC NEWS collection/pipeline does not flood the shared
 * Cloudflare account's Workers/D1/Queue capacity used by other production apps.
 * These counters are TNC-local (system_settings / in-memory per invocation).
 */

export interface RunBudget {
  collectSourcesPerTick: number;
  collectConcurrency: number;
  collectRetryMax: number;
  pipelineItemsPerRun: number;
  d1StatementsSoftLimit: number;
  queueJobsPerTick: number;
  cronMinIntervalSec: number;
  accountIsolationMode: boolean;
  d1Used: number;
}

export async function loadRunBudget(env: Env): Promise<RunBudget> {
  return {
    collectSourcesPerTick: Math.max(
      1,
      parseNumberSetting(await getSetting(env, 'collect_sources_per_tick', '4'), 4),
    ),
    collectConcurrency: Math.max(
      1,
      parseNumberSetting(await getSetting(env, 'collect_concurrency', '1'), 1),
    ),
    collectRetryMax: Math.max(
      1,
      parseNumberSetting(await getSetting(env, 'collect_source_retry_max', '2'), 2),
    ),
    pipelineItemsPerRun: Math.max(
      1,
      parseNumberSetting(await getSetting(env, 'pipeline_items_per_run', '6'), 6),
    ),
    d1StatementsSoftLimit: Math.max(
      50,
      parseNumberSetting(await getSetting(env, 'd1_statements_soft_limit_per_run', '400'), 400),
    ),
    queueJobsPerTick: Math.max(
      1,
      parseNumberSetting(await getSetting(env, 'queue_jobs_per_tick', '2'), 2),
    ),
    cronMinIntervalSec: Math.max(
      300,
      parseNumberSetting(await getSetting(env, 'cron_min_interval_sec', '900'), 900),
    ),
    accountIsolationMode: (await getSetting(env, 'account_isolation_mode', 'true')) !== 'false',
    d1Used: 0,
  };
}

export function trackD1(budget: RunBudget, statements = 1): void {
  budget.d1Used += statements;
}

export function d1BudgetExceeded(budget: RunBudget): boolean {
  return budget.d1Used >= budget.d1StatementsSoftLimit;
}

/** Skip cron ticks that fire too often relative to isolation interval. */
export async function shouldSkipCronForIsolation(env: Env): Promise<{
  skip: boolean;
  reason?: string;
  minIntervalSec: number;
}> {
  const budget = await loadRunBudget(env);
  if (!budget.accountIsolationMode) {
    return { skip: false, minIntervalSec: budget.cronMinIntervalSec };
  }
  const last = await getSetting(env, 'last_cron_pipeline_at', '');
  if (last) {
    const elapsed = (Date.now() - Date.parse(last)) / 1000;
    if (!Number.isNaN(elapsed) && elapsed < budget.cronMinIntervalSec) {
      return {
        skip: true,
        reason: `cron isolation: ${Math.ceil(budget.cronMinIntervalSec - elapsed)}s remaining`,
        minIntervalSec: budget.cronMinIntervalSec,
      };
    }
  }
  return { skip: false, minIntervalSec: budget.cronMinIntervalSec };
}

export async function markCronPipelineStarted(env: Env): Promise<void> {
  await setSetting(env, 'last_cron_pipeline_at', nowIso());
  const day = todayUtc();
  const key = `cron_ticks_${day}`;
  const used = parseNumberSetting(await getSetting(env, key, '0'), 0);
  await setSetting(env, key, String(used + 1));
}
