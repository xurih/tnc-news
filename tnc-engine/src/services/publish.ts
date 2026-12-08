import { writeAudit, writeJobRun } from '../db/audit';
import { requireArticle, toPublicArticle, updateArticle, type ArticleInput } from '../db/articles';
import { ensureThreadsJob } from '../db/social';
import { isAutoThreadsEnabled, isEmergencyStopped } from '../db/settings';
import { EngineError, type Env, type QueueJob } from '../env';
import { buildThreadsCaption } from './summary';

export async function publishArticle(env: Env, id: string): Promise<{
  article: ReturnType<typeof toPublicArticle>;
  socialPostId: string | null;
  threadsQueued: boolean;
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

  // Test-mode articles stay out of public surfaces and must not post to Threads.
  if (article.is_test !== 1 && (await isAutoThreadsEnabled(env))) {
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
  }

  return { article: pub, socialPostId, threadsQueued };
}
