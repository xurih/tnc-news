import type { Env } from '../env';
import { EngineError } from '../env';
import { getSetting, setSetting } from '../db/settings';

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export async function assertFacebookQuota(env: Env): Promise<void> {
  const day = await getSetting(env, 'facebook_posts_day', '');
  const today = todayKey();
  if (day !== today) {
    await setSetting(env, 'facebook_posts_day', today);
    await setSetting(env, 'facebook_posts_today', '0');
  }
  const limit = Number(await getSetting(env, 'facebook_daily_limit', '50')) || 50;
  const used = Number(await getSetting(env, 'facebook_posts_today', '0')) || 0;
  if (used >= limit) {
    throw new EngineError(429, 'facebook_quota', `Facebook daily limit reached (${limit}).`);
  }

  const minInterval = Number(await getSetting(env, 'facebook_min_interval_sec', '120')) || 120;
  const lastAt = await getSetting(env, 'facebook_last_post_at', '');
  if (lastAt) {
    const elapsed = (Date.now() - Date.parse(lastAt)) / 1000;
    if (!Number.isNaN(elapsed) && elapsed < minInterval) {
      throw new EngineError(
        429,
        'facebook_rate',
        `Facebook rate limit: wait ${Math.ceil(minInterval - elapsed)}s before next post.`,
      );
    }
  }
}

export async function bumpFacebookQuota(env: Env): Promise<void> {
  const today = todayKey();
  const day = await getSetting(env, 'facebook_posts_day', '');
  if (day !== today) {
    await setSetting(env, 'facebook_posts_day', today);
    await setSetting(env, 'facebook_posts_today', '1');
  } else {
    const used = Number(await getSetting(env, 'facebook_posts_today', '0')) || 0;
    await setSetting(env, 'facebook_posts_today', String(used + 1));
  }
  await setSetting(env, 'facebook_last_post_at', new Date().toISOString());
}
