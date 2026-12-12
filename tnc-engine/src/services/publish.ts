import { writeAudit, writeJobRun } from '../db/audit';
import { requireArticle, toPublicArticle, updateArticle, type ArticleInput } from '../db/articles';
import { ensureFacebookJob, ensureThreadsJob } from '../db/social';
import {
  isAutoFacebookEnabled,
  isAutoThreadsEnabled,
  isEmergencyStopped,
} from '../db/settings';
import { EngineError, type Env, type QueueJob } from '../env';
import { buildFacebookCaption, buildThreadsCaption } from './summary';

export async function publishArticle(env: Env, id: string): Promise<{
  article: ReturnType<typeof toPublicArticle>;
  socialPostId: string | null;
  threadsQueued: boolean;
  facebookSocialPostId: string | null;
  facebookQueued: boolean;
}> {
  if (await isEmergencyStopped(env)) {
    throw new EngineError(423, 'emergency_stop', 'Emergency stop is enabled. Publishing is blocked.');
  }

  const current = await requireArticle(env, id);
  if (current.sensitive === 1 && current.status !== 'review' && current.status !== 'published') {
    throw new EngineError(
      403,
      'needs_review',
      'Sensitive articles must be marked review/approved before publish.',
    );
  }
  if (!current.title.trim() || !current.content.trim()) {
    throw new EngineError(400, 'incomplete_article', 'Published articles need title and content.');
  }

  const article = await updateArticle(env, id, { status: 'published' } satisfies Partial<ArticleInput>);
  const pub = toPublicArticle(env, article, true);
  await writeAudit(env, 'article_published', {
    id: article.id,
    slug: article.slug,
    url: pub.url,
    isTest: article.is_test === 1,
  });

  let socialPostId: string | null = null;
  let threadsQueued = false;
  let facebookSocialPostId: string | null = null;
  let facebookQueued = false;

  // Test-mode articles stay out of public surfaces and must not post to social.
  if (article.is_test !== 1 && (await isAutoThreadsEnabled(env))) {
    try {
      const caption = buildThreadsCaption(article, pub.url);
      const social = await ensureThreadsJob(env, article.id, caption);
      socialPostId = social.id;
      if (social.status === 'posted') {
        threadsQueued = false;
      } else {
        const job: QueueJob = {
          type: 'threads_publish',
          articleId: article.id,
          socialPostId: social.id,
        };
        await env.JOB_QUEUE.send(job);
        threadsQueued = true;
        await writeJobRun(env, 'threads_publish_enqueue', 'queued', job);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await writeJobRun(env, 'threads_publish_enqueue', 'failed', {
        articleId: article.id,
        message,
      });
      // Website publish already succeeded — do not fail the request for Threads enqueue errors.
    }
  }

  // Facebook is independent: failures must never block website or Threads.
  // Only articles published while auto_facebook_enabled is ON are auto-queued
  // (no historical backfill when the switch is later turned on).
  if (article.is_test !== 1 && (await isAutoFacebookEnabled(env))) {
    try {
      const caption = buildFacebookCaption(article, pub.url);
      const social = await ensureFacebookJob(env, article.id, caption);
      facebookSocialPostId = social.id;
      if (social.status === 'posted') {
        facebookQueued = false;
      } else {
        const job: QueueJob = {
          type: 'facebook_publish',
          articleId: article.id,
          socialPostId: social.id,
        };
        await env.JOB_QUEUE.send(job);
        facebookQueued = true;
        await writeJobRun(env, 'facebook_publish_enqueue', 'queued', job);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await writeJobRun(env, 'facebook_publish_enqueue', 'failed', {
        articleId: article.id,
        message,
      });
    }
  }

  return {
    article: pub,
    socialPostId,
    threadsQueued,
    facebookSocialPostId,
    facebookQueued,
  };
}

/** Manual / retry enqueue for a single published article → Facebook. */
export async function enqueueFacebookPublish(
  env: Env,
  articleId: string,
  options: { force?: boolean } = {},
): Promise<{ socialPostId: string; queued: boolean; alreadyPosted: boolean }> {
  if (await isEmergencyStopped(env)) {
    throw new EngineError(423, 'emergency_stop', 'Emergency stop is enabled. Facebook posting is blocked.');
  }

  const article = await requireArticle(env, articleId);
  if (article.status !== 'published' || article.is_test === 1) {
    throw new EngineError(
      400,
      'article_not_publishable',
      'Only published non-test articles can be posted to Facebook.',
    );
  }

  const pub = toPublicArticle(env, article, true);
  const caption = buildFacebookCaption(article, pub.url);
  const existing = await ensureFacebookJob(env, article.id, caption);

  if (existing.status === 'posted' && existing.external_id && !options.force) {
    return { socialPostId: existing.id, queued: false, alreadyPosted: true };
  }

  // Force re-queue: reset failed/posted-without-id back to pending via ensureFacebookJob path.
  if (existing.status === 'posted' && options.force) {
    throw new EngineError(
      409,
      'already_posted',
      'Facebook post already exists for this article. Deduped — will not re-post.',
    );
  }

  const social = await ensureFacebookJob(env, article.id, caption);
  await env.JOB_QUEUE.send({
    type: 'facebook_publish',
    articleId: article.id,
    socialPostId: social.id,
  } satisfies QueueJob);
  await writeJobRun(env, 'facebook_publish_enqueue', 'queued', {
    articleId: article.id,
    socialPostId: social.id,
    manual: true,
  });

  return { socialPostId: social.id, queued: true, alreadyPosted: false };
}
