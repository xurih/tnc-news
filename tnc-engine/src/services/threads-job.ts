import { writeJobRun } from '../db/audit';
import { getArticleById, toPublicArticle } from '../db/articles';
import { bumpMetric } from '../db/metrics';
import { getSocialPost, markSocialFailed, markSocialPosted } from '../db/social';
import { isEmergencyStopped } from '../db/settings';
import { EngineError, type Env } from '../env';
import { publishTextPost } from '../threads';
import { buildThreadsCaption } from './summary';
import { assertThreadsQuota, bumpThreadsQuota } from './threads-quota';

export async function runThreadsPublishJob(
  env: Env,
  articleId: string,
  socialPostId: string,
): Promise<void> {
  if (await isEmergencyStopped(env)) {
    await markSocialFailed(env, socialPostId, 'Emergency stop enabled');
    await writeJobRun(env, 'threads_publish', 'skipped', { articleId, reason: 'emergency_stop' });
    return;
  }

  const social = await getSocialPost(env, articleId, 'threads');
  if (!social || social.id !== socialPostId) {
    throw new EngineError(404, 'social_not_found', 'Threads social job not found.');
  }
  if (social.status === 'posted' && social.external_id) {
    await writeJobRun(env, 'threads_publish', 'deduped', {
      articleId,
      externalId: social.external_id,
    });
    return;
  }

  const article = await getArticleById(env, articleId);
  if (!article || article.status !== 'published') {
    await markSocialFailed(env, socialPostId, 'Article is not published');
    return;
  }

  try {
    await assertThreadsQuota(env);
  } catch (error) {
    // Soft rate/quota limits: keep pending so cron/retry can drain without burning attempts.
    if (error instanceof EngineError && (error.code === 'threads_rate' || error.code === 'threads_quota')) {
      const waitMatch = error.message.match(/wait (\d+)s/i);
      const waitSec = error.code === 'threads_quota'
        ? 3600
        : Math.max(Number(waitMatch?.[1] || 120), 15);
      const retryAt = new Date(Date.now() + waitSec * 1000).toISOString();
      await env.DB.prepare(
        `UPDATE social_posts SET status = 'pending', error_message = ?, next_retry_at = ?, updated_at = ?
         WHERE id = ?`,
      )
        .bind(error.message.slice(0, 1000), retryAt, new Date().toISOString(), socialPostId)
        .run();
      await writeJobRun(env, 'threads_publish', 'deferred', {
        articleId,
        reason: error.code,
        message: error.message,
        nextRetryAt: retryAt,
      });
      return;
    }
    throw error;
  }

  const pub = toPublicArticle(env, article);
  const text = social.payload_text || buildThreadsCaption(article, pub.url);

  try {
    const result = await publishTextPost(env, text);
    // Permanent URL must come from official API permalink field — never fabricate from mediaId.
    const externalUrl = result.permalink;
    if (!externalUrl) {
      await markSocialPosted(env, socialPostId, result.mediaId, null, text);
      await bumpThreadsQuota(env);
      await bumpMetric(env, 'threads_posted', 1);
      await writeJobRun(env, 'threads_publish', 'posted_no_permalink', {
        articleId,
        mediaId: result.mediaId,
        note: 'Published but permalink field unavailable from API',
        mocked: false,
      });
      return;
    }
    await markSocialPosted(env, socialPostId, result.mediaId, externalUrl, text);
    await bumpThreadsQuota(env);
    await bumpMetric(env, 'threads_posted', 1);
    await writeJobRun(env, 'threads_publish', 'posted', {
      articleId,
      mediaId: result.mediaId,
      externalUrl,
      mocked: false,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Threads publish failed';
    await markSocialFailed(env, socialPostId, message);
    await writeJobRun(env, 'threads_publish', 'failed', { articleId, message });
    throw error;
  }
}
