import type { Env } from '../env';
import { EngineError } from '../env';
import { getSetting, setSetting } from '../db/settings';

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function assertThreadsQuota(env: Env): Promise<void> {
  const day = await getSetting(env, 'threads_posts_day', '');
  const today = todayKey();
  if (day !== today) {
    await setSetting(env, 'threads_posts_day', today);
    await setSetting(env, 'threads_posts_today', '0');
  }
  const limit = Number(await getSetting(env, 'threads_daily_limit', '50')) || 50;
  const used = Number(await getSetting(env, 'threads_posts_today', '0')) || 0;
  if (used >= limit) {
    throw new EngineError(429, 'threads_quota', `Threads daily limit reached (${limit}).`);
  }
}

export async function bumpThreadsQuota(env: Env): Promise<void> {
  const today = todayKey();
  const day = await getSetting(env, 'threads_posts_day', '');
  if (day !== today) {
    await setSetting(env, 'threads_posts_day', today);
    await setSetting(env, 'threads_posts_today', '1');
    return;
  }
  const used = Number(await getSetting(env, 'threads_posts_today', '0')) || 0;
  await setSetting(env, 'threads_posts_today', String(used + 1));
}
