import { EngineError, type Env } from '../env';
import { newId, nowIso } from '../http';

export interface SocialPostRecord {
  id: string;
  article_id: string;
  platform: string;
  status: string;
  external_id: string | null;
  external_url: string | null;
  payload_text: string | null;
  error_message: string | null;
  attempt_count: number;
  dedupe_key: string;
  next_retry_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function getSocialPost(
  env: Env,
  articleId: string,
  platform: string,
): Promise<SocialPostRecord | null> {
  return (
    (await env.DB.prepare('SELECT * FROM social_posts WHERE article_id = ? AND platform = ?')
      .bind(articleId, platform)
      .first<SocialPostRecord>()) ?? null
  );
}

export async function listSocialPosts(env: Env, limit = 50): Promise<SocialPostRecord[]> {
  const res = await env.DB.prepare(
    `SELECT * FROM social_posts ORDER BY created_at DESC LIMIT ?`,
  )
    .bind(limit)
    .all<SocialPostRecord>();
  return res.results ?? [];
}

async function ensureSocialJob(
  env: Env,
  articleId: string,
  platform: 'threads' | 'facebook',
  payloadText: string,
): Promise<SocialPostRecord> {
  const existing = await getSocialPost(env, articleId, platform);
  if (existing && (existing.status === 'posted' || existing.status === 'pending')) {
    return existing;
  }

  const dedupeKey = `${platform}:${articleId}`;
  const ts = nowIso();

  if (existing) {
    await env.DB.prepare(
      `UPDATE social_posts SET status = 'pending', payload_text = ?, error_message = NULL,
       next_retry_at = NULL, updated_at = ? WHERE id = ?`,
    )
      .bind(payloadText, ts, existing.id)
      .run();
    return (await getSocialPost(env, articleId, platform))!;
  }

  const id = newId('soc');
  try {
    await env.DB.prepare(
      `INSERT INTO social_posts (
        id, article_id, platform, status, external_id, external_url, payload_text,
        error_message, attempt_count, dedupe_key, next_retry_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'pending', NULL, NULL, ?, NULL, 0, ?, NULL, ?, ?)`,
    )
      .bind(id, articleId, platform, payloadText, dedupeKey, ts, ts)
      .run();
  } catch (error) {
    const again = await getSocialPost(env, articleId, platform);
    if (again) return again;
    throw error;
  }

  return (await getSocialPost(env, articleId, platform))!;
}

export async function ensureThreadsJob(
  env: Env,
  articleId: string,
  payloadText: string,
): Promise<SocialPostRecord> {
  return ensureSocialJob(env, articleId, 'threads', payloadText);
}

export async function ensureFacebookJob(
  env: Env,
  articleId: string,
  payloadText: string,
): Promise<SocialPostRecord> {
  return ensureSocialJob(env, articleId, 'facebook', payloadText);
}

export async function markSocialPosted(
  env: Env,
  id: string,
  externalId: string,
  externalUrl: string | null,
  payloadText: string,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE social_posts SET status = 'posted', external_id = ?, external_url = ?,
     payload_text = ?, error_message = NULL, updated_at = ? WHERE id = ?`,
  )
    .bind(externalId, externalUrl, payloadText, nowIso(), id)
    .run();
}

export async function markSocialFailed(env: Env, id: string, message: string): Promise<void> {
  const row = await env.DB.prepare('SELECT attempt_count FROM social_posts WHERE id = ?')
    .bind(id)
    .first<{ attempt_count: number }>();
  if (!row) throw new EngineError(404, 'social_not_found', 'Social post not found.');
  const attempts = (row.attempt_count || 0) + 1;
  const retryAt = new Date(Date.now() + Math.min(attempts, 6) * 5 * 60_000).toISOString();
  await env.DB.prepare(
    `UPDATE social_posts SET status = 'failed', attempt_count = ?, error_message = ?,
     next_retry_at = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(attempts, message.slice(0, 1000), retryAt, nowIso(), id)
    .run();
}

export async function listRetryableSocial(
  env: Env,
  platform?: 'threads' | 'facebook',
): Promise<SocialPostRecord[]> {
  if (platform) {
    const res = await env.DB.prepare(
      `SELECT * FROM social_posts
       WHERE platform = ?
         AND status IN ('failed', 'pending')
         AND (next_retry_at IS NULL OR next_retry_at <= ?)
         AND attempt_count < 5
         AND external_id IS NULL
       ORDER BY updated_at ASC LIMIT 20`,
    )
      .bind(platform, nowIso())
      .all<SocialPostRecord>();
    return res.results ?? [];
  }

  const res = await env.DB.prepare(
    `SELECT * FROM social_posts
     WHERE platform IN ('threads', 'facebook')
       AND status IN ('failed', 'pending')
       AND (next_retry_at IS NULL OR next_retry_at <= ?)
       AND attempt_count < 5
       AND external_id IS NULL
     ORDER BY updated_at ASC LIMIT 20`,
  )
    .bind(nowIso())
    .all<SocialPostRecord>();
  return res.results ?? [];
}

export async function listSocialPostsByPlatform(
  env: Env,
  platform: string,
  limit = 50,
): Promise<SocialPostRecord[]> {
  const res = await env.DB.prepare(
    `SELECT * FROM social_posts WHERE platform = ? ORDER BY created_at DESC LIMIT ?`,
  )
    .bind(platform, limit)
    .all<SocialPostRecord>();
  return res.results ?? [];
}
