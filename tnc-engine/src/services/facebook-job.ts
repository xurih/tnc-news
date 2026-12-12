import { writeJobRun } from '../db/audit';
import { getArticleById, toPublicArticle } from '../db/articles';
import { bumpMetric } from '../db/metrics';
import { getSocialPost, markSocialFailed, markSocialPosted } from '../db/social';
import { isEmergencyStopped } from '../db/settings';
import { EngineError, type Env } from '../env';
import { publishPageFeedPost } from '../facebook';
import { buildFacebookCaption } from './summary';
import { assertFacebookQuota, bumpFacebookQuota } from './facebook-quota';

export async function runFacebookPublishJob(
  env: Env,
  articleId: string,
  socialPostId: string,
): Promise<void> {
  if (await isEmergencyStopped(env)) {
    await markSocialFailed(env, socialPostId, 'Emergency stop enabled');
    await writeJobRun(env, 'facebook_publish', 'skipped', { articleId, reason: 'emergency_stop' });
    return;
  }

  const social = await getSocialPost(env, articleId, 'facebook');
  if (!social || social.id !== socialPostId) {
    throw new EngineError(404, 'social_not_found', 'Facebook social job not found.');
  }
  if (social.status === 'posted' && social.external_id) {
    await writeJobRun(env, 'facebook_publish', 'deduped', {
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
    await assertFacebookQuota(env);
  } catch (error) {
    // Soft rate/quota limits: keep pending so cron/retry can drain without burning attempts.
    if (
      error instanceof EngineError &&
      (error.code === 'facebook_rate' || error.code === 'facebook_quota')
    ) {
      const waitMatch = error.message.match(/wait (\d+)s/i);
      const waitSec =
        error.code === 'facebook_quota'
          ? 3600
          : Math.max(Number(waitMatch?.[1] || 120), 15);
      const retryAt = new Date(Date.now() + waitSec * 1000).toISOString();
      await env.DB.prepare(
        `UPDATE social_posts SET status = 'pending', error_message = ?, next_retry_at = ?, updated_at = ?
         WHERE id = ?`,
      )
        .bind(error.message.slice(0, 1000), retryAt, new Date().toISOString(), socialPostId)
        .run();
      await writeJobRun(env, 'facebook_publish', 'deferred', {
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
  const text = social.payload_text || buildFacebookCaption(article, pub.url);

  try {
    const result = await publishPageFeedPost(env, text, pub.url);
    const externalUrl = result.permalink;
    await markSocialPosted(env, socialPostId, result.postId, externalUrl, text);
    await bumpFacebookQuota(env);
    await bumpMetric(env, 'facebook_posted', 1);
    await writeJobRun(env, 'facebook_publish', 'posted', {
      articleId,
      postId: result.postId,
      externalUrl,
      mocked: false,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Facebook publish failed';
    await markSocialFailed(env, socialPostId, message);
    await writeJobRun(env, 'facebook_publish', 'failed', { articleId, message });
    // Do not rethrow — Facebook failures must not poison the shared queue retry budget
    // for website / Threads work on subsequent messages in the same batch.
  }
}
