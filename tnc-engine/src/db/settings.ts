import type { Env } from '../env';
import { nowIso } from '../http';

export async function getSetting(env: Env, key: string, fallback = ''): Promise<string> {
  const row = await env.DB.prepare('SELECT value FROM system_settings WHERE key = ?')
    .bind(key)
    .first<{ value: string }>();
  return row?.value ?? fallback;
}

export async function setSetting(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(key, value, nowIso())
    .run();
}

export async function isEmergencyStopped(env: Env): Promise<boolean> {
  return (await getSetting(env, 'emergency_stop', 'false')) === 'true';
}

export async function isScheduledPublishEnabled(env: Env): Promise<boolean> {
  return (await getSetting(env, 'scheduled_publish_enabled', 'false')) === 'true';
}

export async function isAutoThreadsEnabled(env: Env): Promise<boolean> {
  return (await getSetting(env, 'auto_threads_enabled', 'true')) === 'true';
}

/** Default OFF — admin enables after Facebook test posts succeed. */
export async function isAutoFacebookEnabled(env: Env): Promise<boolean> {
  return (await getSetting(env, 'auto_facebook_enabled', 'false')) === 'true';
}

export async function isAutoCollectEnabled(env: Env): Promise<boolean> {
  return (await getSetting(env, 'auto_collect_enabled', 'false')) === 'true';
}

export async function isAutoPublishMasterEnabled(env: Env): Promise<boolean> {
  return (await getSetting(env, 'auto_publish_master', 'false')) === 'true';
}

export async function isPipelineTestMode(env: Env): Promise<boolean> {
  return (await getSetting(env, 'pipeline_test_mode', 'true')) === 'true';
}
