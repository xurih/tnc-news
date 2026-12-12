import { assertAdminAuthorized } from './auth';
import { writeAudit, writeJobRun } from './db/audit';
import {
  createArticle,
  getArticleBySlug,
  listArticles,
  requireArticle,
  retractArticle,
  setPinned,
  toPublicArticle,
  updateArticle,
  type ArticleInput,
} from './db/articles';
import { getOpsSnapshot } from './db/metrics';
import {
  getSetting,
  isAutoCollectEnabled,
  isAutoPublishMasterEnabled,
  isEmergencyStopped,
  isPipelineTestMode,
  isScheduledPublishEnabled,
  setSetting,
} from './db/settings';
import { listRetryableSocial, listSocialPosts, listSocialPostsByPlatform } from './db/social';
import { EngineError, type Env, type QueueJob } from './env';
import {
  deleteFacebookPost,
  getFacebookAuthStatus,
  publishPageFeedPost,
} from './facebook';
import { renderArticleHtml, renderNewsSitemap } from './html/article-page';
import {
  errorResponse,
  html,
  json,
  nowIso,
  optionsCors,
  readJsonBody,
  withCors,
  xml,
} from './http';
import { smokeTestAi, testQwenNewsEdit, verifyProviders } from './services/ai-edit';
import { getAiGatewayStatus, updateAiGatewaySettings } from './services/ai-gateway';
import { parseNumberSetting } from './services/ai-gateway/quota';
import { cleanupTestLane } from './services/cleanup-test';
import { runCollection } from './services/collect';
import {
  coverStockStats,
  maybeRefillCoverStock,
  seedCoverStock,
} from './services/cover-stock';
import { runFacebookPublishJob } from './services/facebook-job';
import { resolveCoverImage } from './services/media';
import { runPipeline } from './services/pipeline';
import { enqueueFacebookPublish, publishArticle } from './services/publish';
import {
  loadRunBudget,
  markCronPipelineStarted,
  shouldSkipCronForIsolation,
} from './services/resource-budget';
import { runThreadsPublishJob } from './services/threads-job';
import { deleteThreadsMedia, publishTextPost } from './threads';

const TEST_POST_TEXT =
  'TNC Engine Threads API connectivity test — posted by tnc-engine Worker (real API, not a mock).';

const FACEBOOK_TEST_POST_TEXT =
  'TNC Engine Facebook Page API connectivity test — posted by tnc-engine Worker (real API, not a mock).';

function pathOf(url: URL): string {
  return url.pathname.replace(/\/+$/, '') || '/';
}

function isPublicArticle(row: { status: string; is_test?: number | null }): boolean {
  return row.status === 'published' && row.is_test !== 1;
}

async function handlePublic(request: Request, env: Env, path: string): Promise<Response | null> {
  if (request.method === 'GET' && path === '/v1/public/feed') {
    const rows = await listArticles(env, { status: 'published', limit: 100, includeTest: false });
    const news = rows.filter((r) => isPublicArticle(r)).map((r) => {
      const pub = toPublicArticle(env, r);
      return {
        id: pub.id,
        slug: pub.slug,
        title: pub.title,
        category: pub.category,
        excerpt: pub.excerpt,
        author: pub.author,
        date: pub.date,
        image: pub.image,
        featured: pub.pinned,
        pinned: pub.pinned,
        published: true,
        url: pub.url,
        tags: pub.tags,
      };
    });
    return json({
      ok: true,
      brand: {
        name: env.BRAND_NAME,
        handle: env.BRAND_HANDLE,
        founded: env.BRAND_FOUNDED,
        site: env.SITE_PUBLIC_URL,
      },
      news,
      updatedAt: new Date().toISOString(),
    });
  }

  if (request.method === 'GET' && path.startsWith('/v1/public/articles/')) {
    const slug = decodeURIComponent(path.slice('/v1/public/articles/'.length));
    const row = await getArticleBySlug(env, slug);
    if (!row || !isPublicArticle(row)) {
      throw new EngineError(404, 'article_not_found', 'Published article not found.');
    }
    return json({ ok: true, article: toPublicArticle(env, row, true) });
  }

  if (request.method === 'GET' && (path === '/sitemap-news.xml' || path === '/v1/public/sitemap-news.xml')) {
    const rows = await listArticles(env, { status: 'published', limit: 1000, includeTest: false });
    const articles = rows.filter((r) => isPublicArticle(r)).map((r) => toPublicArticle(env, r));
    return xml(renderNewsSitemap(articles));
  }

  if (request.method === 'GET' && path.startsWith('/news/')) {
    const slug = decodeURIComponent(path.slice('/news/'.length));
    if (!slug || slug.includes('/')) return null;
    const row = await getArticleBySlug(env, slug);
    if (!row || !isPublicArticle(row)) {
      return html('<!doctype html><title>Not Found</title><h1>找不到新聞</h1>', 404, {
        'cache-control': 'no-store',
      });
    }
    return html(renderArticleHtml(env, toPublicArticle(env, row, true)), 200, {
      'cache-control': 'public, max-age=60',
    });
  }

  if (request.method === 'GET' && path.startsWith('/v1/public/media/')) {
    if (!env.MEDIA) {
      throw new EngineError(503, 'media_unavailable', 'R2 media bucket is not bound.');
    }
    const key = decodeURIComponent(path.slice('/v1/public/media/'.length));
    if (!key || key.includes('..')) {
      throw new EngineError(400, 'invalid_media_key', 'Invalid media key.');
    }
    const obj = await env.MEDIA.get(key);
    if (!obj) {
      throw new EngineError(404, 'media_not_found', 'Media object not found.');
    }
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('cache-control', 'public, max-age=86400');
    return new Response(obj.body, { headers });
  }

  return null;
}

async function cleanupAcceptanceArticle(env: Env): Promise<Record<string, unknown>> {
  const articleId = 'art_e73824ebbde441ea9ad2127569e97caf';
  const mediaId = '17958809229037098';
  const article = await requireArticle(env, articleId);
  const retracted = await retractArticle(env, articleId);

  let threadsDelete: Record<string, unknown> = {
    attempted: true,
    deleted: false,
  };
  try {
    const result = await deleteThreadsMedia(env, mediaId);
    threadsDelete = { attempted: true, deleted: true, result };
    await env.DB.prepare(
      `UPDATE social_posts SET status = 'deleted', updated_at = ?, error_message = NULL WHERE external_id = ?`,
    )
      .bind(new Date().toISOString(), mediaId)
      .run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    threadsDelete = {
      attempted: true,
      deleted: false,
      error: message,
      manualDeleteUrl: 'https://www.threads.net/@twtnc/post/17958809229037098',
      note: '官方 API 刪除失敗或缺少 threads_delete 權限時，請以手動連結刪除。',
    };
  }

  await writeAudit(env, 'cleanup_acceptance_test', {
    articleId,
    mediaId,
    previousStatus: article.status,
    threadsDelete,
  });
  await writeJobRun(env, 'cleanup_acceptance_test', 'ok', {
    articleId,
    mediaId,
    threadsDelete,
    keptInternalProof: true,
  });

  return {
    article: toPublicArticle(env, retracted, true),
    threadsDelete,
    feedCleared: true,
    internalRecordsPreserved: true,
  };
}

async function handleAdmin(request: Request, env: Env, path: string): Promise<Response | null> {
  assertAdminAuthorized(request, env);

  if (request.method === 'GET' && path === '/v1/admin/overview') {
    const published = await listArticles(env, { status: 'published', limit: 500, includeTest: true });
    const drafts = await listArticles(env, { status: 'draft', limit: 500, includeTest: true });
    const review = await listArticles(env, { status: 'review', limit: 500, includeTest: true });
    const social = await listSocialPosts(env, 20);
    const jobs = await env.DB.prepare(
      `SELECT * FROM job_runs ORDER BY created_at DESC LIMIT 20`,
    ).all();
    const ops = await getOpsSnapshot(env);
    return json({
      ok: true,
      overview: {
        publishedCount: published.filter((a) => a.is_test !== 1).length,
        draftCount: drafts.length,
        reviewCount: review.length,
        testArticleCount: published.filter((a) => a.is_test === 1).length + drafts.filter((a) => a.is_test === 1).length,
        emergencyStop: await isEmergencyStopped(env),
        scheduledPublishEnabled: await isScheduledPublishEnabled(env),
        autoCollectEnabled: await isAutoCollectEnabled(env),
        autoPublishMaster: await isAutoPublishMasterEnabled(env),
        pipelineTestMode: await isPipelineTestMode(env),
        autoThreadsEnabled: (await getSetting(env, 'auto_threads_enabled', 'true')) === 'true',
        autoFacebookEnabled: (await getSetting(env, 'auto_facebook_enabled', 'false')) === 'true',
        threadsTokenConfigured: Boolean(env.THREADS_ACCESS_TOKEN?.trim()),
        facebookConfigured: Boolean(
          env.FACEBOOK_PAGE_ID?.trim() && env.FACEBOOK_PAGE_ACCESS_TOKEN?.trim(),
        ),
        workersAiConfigured: Boolean(env.AI),
        instagramConnected: false,
        facebookConnected: Boolean(
          env.FACEBOOK_PAGE_ID?.trim() && env.FACEBOOK_PAGE_ACCESS_TOKEN?.trim(),
        ),
        facebookAuth: await getFacebookAuthStatus(env),
      },
      ops,
      recentSocial: social,
      recentJobs: jobs.results ?? [],
    });
  }

  if (request.method === 'GET' && path === '/v1/admin/ops') {
    return json({ ok: true, ops: await getOpsSnapshot(env) });
  }

  if (request.method === 'POST' && path === '/v1/admin/ai/smoke') {
    return json({ ok: true, result: await smokeTestAi(env) });
  }

  if (request.method === 'POST' && path === '/v1/admin/ai/verify-providers') {
    return json({ ok: true, result: await verifyProviders(env) });
  }

  if (request.method === 'POST' && path === '/v1/admin/ai/test-qwen') {
    return json({ ok: true, result: await testQwenNewsEdit(env) });
  }

  if (request.method === 'POST' && path === '/v1/admin/ai/probe-model') {
    const body = await readJsonBody<{ model?: string }>(request);
    const model = (body.model || '@cf/meta/llama-4-scout-17b-16e-instruct').trim();
    if (!env.AI) return json({ ok: false, error: 'AI binding missing' }, 503);
    try {
      const raw = await (env.AI as { run: (m: string, i: unknown) => Promise<unknown> }).run(model, {
        messages: [
          { role: 'system', content: 'Reply with one short Traditional Chinese sentence.' },
          { role: 'user', content: '用一句話說明今天適合出門注意什麼。' },
        ],
        max_tokens: 80,
      });
      const keys =
        raw && typeof raw === 'object' ? Object.keys(raw as object) : [typeof raw];
      return json({
        ok: true,
        model,
        keys,
        preview: JSON.stringify(raw).slice(0, 800),
      });
    } catch (error) {
      return json({
        ok: false,
        model,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (request.method === 'GET' && path === '/v1/admin/ai/gateway') {
    return json({ ok: true, gateway: await getAiGatewayStatus(env) });
  }

  if (request.method === 'POST' && path === '/v1/admin/ai/gateway') {
    const body = await readJsonBody<Record<string, string | boolean | number>>(request);
    const gateway = await updateAiGatewaySettings(env, body);
    await writeAudit(env, 'ai_gateway_settings_updated', body, 'admin');
    return json({ ok: true, gateway });
  }

  if (request.method === 'GET' && path === '/v1/admin/articles') {
    const url = new URL(request.url);
    const status = (url.searchParams.get('status') || 'all') as ArticleInput['status'] | 'all';
    const includeTest = url.searchParams.get('includeTest') === '1';
    const rows = await listArticles(env, {
      status: status === 'all' ? 'all' : status,
      limit: 200,
      includeTest,
    });
    return json({
      ok: true,
      articles: rows.map((r) => toPublicArticle(env, r, true)),
    });
  }

  if (request.method === 'POST' && path === '/v1/admin/articles') {
    const body = await readJsonBody<ArticleInput & { isTest?: boolean }>(request);
    const testMode = await isPipelineTestMode(env);
    const row = await createArticle(env, {
      ...body,
      isTest: body.isTest ?? testMode,
    });
    await writeAudit(env, 'article_created', { id: row.id, slug: row.slug, isTest: row.is_test }, 'admin');
    return json({ ok: true, article: toPublicArticle(env, row, true) }, 201);
  }

  if (request.method === 'PATCH' && path.startsWith('/v1/admin/articles/')) {
    const rest = path.slice('/v1/admin/articles/'.length);
    const [id, action] = rest.split('/');
    if (action === 'publish') {
      const result = await publishArticle(env, id);
      return json({ ok: true, ...result, mocked: false });
    }
    if (action === 'pin') {
      const body = await readJsonBody<{ pinned?: boolean }>(request);
      const row = await setPinned(env, id, Boolean(body.pinned));
      await writeAudit(env, body.pinned ? 'article_pinned' : 'article_unpinned', { id }, 'admin');
      return json({ ok: true, article: toPublicArticle(env, row, true) });
    }
    if (action === 'retract') {
      const row = await retractArticle(env, id);
      await writeAudit(env, 'article_retracted', { id }, 'admin');
      return json({ ok: true, article: toPublicArticle(env, row, true) });
    }
    const body = await readJsonBody<Partial<ArticleInput>>(request);
    const row = await updateArticle(env, id, body);
    await writeAudit(env, 'article_updated', { id, status: row.status }, 'admin');
    return json({ ok: true, article: toPublicArticle(env, row, true) });
  }

  if (request.method === 'POST' && path === '/v1/admin/cleanup/acceptance-test') {
    const result = await cleanupAcceptanceArticle(env);
    return json({ ok: true, result });
  }

  if (request.method === 'POST' && path === '/v1/admin/cleanup/test-lane') {
    const result = await cleanupTestLane(env);
    return json({ ok: true, result });
  }

  if (request.method === 'POST' && path === '/v1/admin/acceptance/run20') {
    // Full test-lane pipeline: collect many due sources, edit/publish as is_test only.
    await setSetting(env, 'pipeline_test_mode', 'true');
    await setSetting(env, 'auto_publish_master', 'false');
    const result = await runPipeline(env, 'test');
    const testArticles = await listArticles(env, { includeTest: true, limit: 200 });
    const onlyTest = testArticles.filter((a) => a.is_test === 1);
    const publicRows = await listArticles(env, { status: 'published', includeTest: false, limit: 50 });
    const sourceStats = await env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM sources) AS total_sources,
         (SELECT COUNT(*) FROM sources WHERE enabled = 1) AS enabled_sources,
         (SELECT COUNT(*) FROM source_items WHERE is_test = 1) AS test_items,
         (SELECT COUNT(DISTINCT source_id) FROM source_items WHERE is_test = 1) AS distinct_test_sources`,
    ).first();
    return json({
      ok: true,
      result,
      acceptance: {
        testArticles: onlyTest.length,
        testPublished: onlyTest.filter((a) => a.status === 'published').length,
        distinctTypes: [...new Set(onlyTest.map((a) => a.category))],
        publicPublishedCount: publicRows.length,
        sourceStats,
      },
    });
  }

  if (request.method === 'GET' && path === '/v1/admin/readiness') {
    const ops = await getOpsSnapshot(env);
    const publicRows = await listArticles(env, { status: 'published', includeTest: false, limit: 20 });
    const testPublished = await env.DB.prepare(
      `SELECT COUNT(*) AS c FROM articles WHERE is_test = 1 AND status = 'published'`,
    ).first<{ c: number }>();
    const enabledSources = await env.DB.prepare(
      `SELECT COUNT(*) AS c FROM sources WHERE enabled = 1 AND COALESCE(kind,'manual') != 'manual'`,
    ).first<{ c: number }>();
    const localEnabled = await env.DB.prepare(
      `SELECT COUNT(*) AS c FROM sources WHERE enabled = 1 AND sector = 'local'`,
    ).first<{ c: number }>();
    const gateway = await getAiGatewayStatus(env);
    const threadsLimit = parseNumberSetting(await getSetting(env, 'threads_daily_limit', '50'), 50);
    return json({
      ok: true,
      readiness: {
        enabledSources: enabledSources?.c || 0,
        localGovSourcesEnabled: localEnabled?.c || 0,
        publicPublishedCount: publicRows.length,
        lingeringTestPublished: testPublished?.c || 0,
        pipelineTestMode: await isPipelineTestMode(env),
        autoPublishMaster: await isAutoPublishMasterEnabled(env),
        freeOnlyMode: gateway.freeOnlyMode,
        // Under FREE_ONLY_MODE expected paid AI cost is $0; usage is neurons/tokens within free tier.
        estimatedDailyAiCostUsd: gateway.freeOnlyMode ? 0 : gateway.quota.costLimitUsd,
        estimatedDailyThreadsCap: threadsLimit,
        aiGateway: {
          primaryModel: gateway.primaryModel,
          neuronsRemaining: gateway.quota.neuronsRemaining,
          todayCostUsd: gateway.today.costUsd,
          successRate: gateway.today.successRate,
        },
        goLiveConditions: [
          'pipeline_test_mode=false',
          'auto_publish_master=true',
          'scheduled_publish_enabled=true',
          'auto_collect_enabled=true',
          'lingeringTestPublished=0',
          'enabledSources>=20 with verified feeds',
          'acceptance run20 success rate reviewed',
          'free_only_mode reviewed (default true = $0 AI API spend)',
        ],
        ops,
      },
    });
  }

  if (request.method === 'POST' && path.startsWith('/v1/admin/social/') && path.endsWith('/delete-remote')) {
    const socialId = path.split('/')[4];
    const posts = await listSocialPosts(env, 200);
    const target = posts.find((p) => p.id === socialId);
    if (!target?.external_id) {
      throw new EngineError(404, 'social_not_found', 'Social post with external id not found.');
    }
    try {
      if (target.platform === 'facebook') {
        const deleted = await deleteFacebookPost(env, target.external_id);
        await env.DB.prepare(
          `UPDATE social_posts SET status = 'deleted', updated_at = ? WHERE id = ?`,
        )
          .bind(new Date().toISOString(), target.id)
          .run();
        return json({ ok: true, deleted: true, platform: 'facebook', result: deleted, mocked: false });
      }
      const deleted = await deleteThreadsMedia(env, target.external_id);
      await env.DB.prepare(
        `UPDATE social_posts SET status = 'deleted', updated_at = ? WHERE id = ?`,
      )
        .bind(new Date().toISOString(), target.id)
        .run();
      return json({ ok: true, deleted: true, platform: 'threads', result: deleted, mocked: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const manualDeleteUrl =
        target.external_url ||
        (target.platform === 'facebook'
          ? `https://www.facebook.com/${target.external_id}`
          : `https://www.threads.net/@twtnc/post/${target.external_id}`);
      return json({
        ok: false,
        deleted: false,
        error: message,
        manualDeleteUrl,
      }, 502);
    }
  }

  if (request.method === 'GET' && path === '/v1/admin/social') {
    const url = new URL(request.url);
    const platform = url.searchParams.get('platform');
    if (platform === 'facebook' || platform === 'threads') {
      return json({ ok: true, posts: await listSocialPostsByPlatform(env, platform, 100) });
    }
    return json({ ok: true, posts: await listSocialPosts(env, 100) });
  }

  if (request.method === 'GET' && path === '/v1/admin/social/facebook/status') {
    const auth = await getFacebookAuthStatus(env);
    return json({
      ok: true,
      auth,
      autoFacebookEnabled: (await getSetting(env, 'auto_facebook_enabled', 'false')) === 'true',
      dailyLimit: parseNumberSetting(await getSetting(env, 'facebook_daily_limit', '50'), 50),
      postsToday:
        (await getSetting(env, 'facebook_posts_day', '')) === new Date().toISOString().slice(0, 10)
          ? parseNumberSetting(await getSetting(env, 'facebook_posts_today', '0'), 0)
          : 0,
      minIntervalSec: parseNumberSetting(
        await getSetting(env, 'facebook_min_interval_sec', '120'),
        120,
      ),
    });
  }

  if (request.method === 'POST' && path === '/v1/admin/social/facebook/publish') {
    const body = await readJsonBody<{ articleId?: string }>(request);
    if (!body.articleId?.trim()) {
      throw new EngineError(400, 'invalid_article_id', 'articleId is required.');
    }
    const result = await enqueueFacebookPublish(env, body.articleId.trim());
    return json({ ok: true, ...result, mocked: false });
  }

  if (request.method === 'POST' && path === '/v1/admin/social/facebook/retry') {
    const pending = await env.DB.prepare(
      `SELECT id, article_id FROM social_posts
       WHERE platform = 'facebook'
         AND status IN ('pending', 'failed')
         AND (next_retry_at IS NULL OR next_retry_at <= ?)
         AND attempt_count < 5
         AND external_id IS NULL
       ORDER BY created_at ASC LIMIT 1`,
    )
      .bind(nowIso())
      .all<{ id: string; article_id: string }>();
    const rows = pending.results ?? [];
    let queued = 0;
    for (const row of rows) {
      await env.JOB_QUEUE.send({
        type: 'facebook_publish',
        articleId: row.article_id,
        socialPostId: row.id,
      } satisfies QueueJob);
      queued += 1;
    }
    await writeJobRun(env, 'facebook_retry_enqueue', 'queued', { queued });
    return json({ ok: true, queued, socialPostIds: rows.map((r) => r.id) });
  }

  if (request.method === 'POST' && path === '/v1/admin/social/retry') {
    // Queue at most one Threads job so min-interval soft-defer can drain cleanly.
    const pending = await env.DB.prepare(
      `SELECT id, article_id FROM social_posts
       WHERE platform = 'threads'
         AND status IN ('pending', 'failed')
         AND (next_retry_at IS NULL OR next_retry_at <= ?)
         AND attempt_count < 5
         AND external_id IS NULL
       ORDER BY created_at ASC LIMIT 1`,
    )
      .bind(nowIso())
      .all<{ id: string; article_id: string }>();
    const rows = pending.results ?? [];
    let queued = 0;
    for (const row of rows) {
      await env.JOB_QUEUE.send({
        type: 'threads_publish',
        articleId: row.article_id,
        socialPostId: row.id,
      } satisfies QueueJob);
      queued += 1;
    }
    // Also drain one Facebook retry independently (does not block Threads).
    const fbPending = await env.DB.prepare(
      `SELECT id, article_id FROM social_posts
       WHERE platform = 'facebook'
         AND status IN ('pending', 'failed')
         AND (next_retry_at IS NULL OR next_retry_at <= ?)
         AND attempt_count < 5
         AND external_id IS NULL
       ORDER BY created_at ASC LIMIT 1`,
    )
      .bind(nowIso())
      .all<{ id: string; article_id: string }>();
    const fbRows = fbPending.results ?? [];
    let facebookQueued = 0;
    for (const row of fbRows) {
      await env.JOB_QUEUE.send({
        type: 'facebook_publish',
        articleId: row.article_id,
        socialPostId: row.id,
      } satisfies QueueJob);
      facebookQueued += 1;
    }
    await writeJobRun(env, 'social_retry_enqueue', 'queued', {
      threadsQueued: queued,
      facebookQueued,
    });
    return json({
      ok: true,
      queued,
      facebookQueued,
      socialPostIds: rows.map((r) => r.id),
      facebookSocialPostIds: fbRows.map((r) => r.id),
    });
  }

  if (request.method === 'GET' && path === '/v1/admin/sources') {
    const res = await env.DB.prepare('SELECT * FROM sources ORDER BY enabled DESC, name ASC').all();
    return json({ ok: true, sources: res.results ?? [] });
  }

  if (request.method === 'POST' && path === '/v1/admin/collect') {
    const body = await readJsonBody<{ mode?: 'live' | 'test' }>(request).catch(() => ({ mode: 'test' as const }));
    const mode = body.mode === 'live' ? 'live' : 'test';
    const result = await runCollection(env, mode);
    return json({ ok: true, result });
  }

  if (request.method === 'POST' && path === '/v1/admin/pipeline/run') {
    const body = await readJsonBody<{ mode?: 'live' | 'test' }>(request).catch(() => ({ mode: 'test' as const }));
    const mode = body.mode === 'live' ? 'live' : 'test';
    if (mode === 'live' && !(await isAutoPublishMasterEnabled(env))) {
      // live collection/edit allowed for dry-run publish only when master on; still allow test
    }
    const result = await runPipeline(env, mode);
    return json({ ok: true, result });
  }

  if (request.method === 'GET' && path === '/v1/admin/covers/stock') {
    return json({ ok: true, stock: await coverStockStats(env) });
  }

  if (request.method === 'POST' && path === '/v1/admin/covers/seed') {
    const body = await readJsonBody<{ maxStore?: number; async?: boolean }>(request).catch(
      () => ({}) as { maxStore?: number; async?: boolean },
    );
    const maxStore = Math.max(10, Math.min(Number(body.maxStore) || 80, 200));
    if (body.async) {
      await env.JOB_QUEUE.send({ type: 'seed_covers', maxStore } satisfies QueueJob);
      return json({ ok: true, queued: true, maxStore });
    }
    const result = await seedCoverStock(env, { maxStore });
    return json({ ok: true, result, stock: await coverStockStats(env) });
  }

  if (request.method === 'POST' && path === '/v1/admin/covers/refresh-published') {
    const body = await readJsonBody<{ limit?: number }>(request).catch(() => ({ limit: 20 }));
    const limit = Math.max(1, Math.min(Number(body.limit) || 20, 50));
    const rows = await env.DB.prepare(
      `SELECT id, title, category, cover_url, cover_license FROM articles
       WHERE status = 'published' AND is_test = 0
         AND (cover_url IS NULL OR cover_url LIKE '%/cards/%' OR cover_license = 'tnc-owned')
       ORDER BY published_at DESC LIMIT ?`,
    )
      .bind(limit)
      .all<{ id: string; title: string; category: string; cover_url: string | null; cover_license: string | null }>();
    const updated: Array<Record<string, unknown>> = [];
    for (const row of rows.results || []) {
      const cover = await resolveCoverImage(env, {
        title: row.title,
        category: row.category || '社會',
        articleId: row.id,
      });
      if (cover.usedBrandedCard) continue;
      await updateArticle(env, row.id, {
        coverUrl: cover.coverUrl,
        ogImage: cover.coverUrl,
        coverLicense: cover.coverLicense,
      });
      updated.push({ id: row.id, coverUrl: cover.coverUrl, license: cover.coverLicense, fromStock: cover.fromStock });
    }
    return json({ ok: true, updated: updated.length, items: updated, stock: await coverStockStats(env) });
  }

  if (request.method === 'GET' && path === '/v1/admin/jobs') {
    const res = await env.DB.prepare(
      `SELECT * FROM job_runs ORDER BY created_at DESC LIMIT 100`,
    ).all();
    return json({ ok: true, jobs: res.results ?? [] });
  }

  if (request.method === 'GET' && path === '/v1/admin/pipeline-runs') {
    const res = await env.DB.prepare(
      `SELECT * FROM pipeline_runs ORDER BY started_at DESC LIMIT 50`,
    ).all();
    return json({ ok: true, runs: res.results ?? [] });
  }

  if (request.method === 'GET' && path === '/v1/admin/settings') {
    const res = await env.DB.prepare('SELECT key, value, updated_at FROM system_settings').all();
    return json({ ok: true, settings: res.results ?? [] });
  }

  if (request.method === 'POST' && path === '/v1/admin/settings') {
    const body = await readJsonBody<Record<string, string | boolean | number>>(request);
    const boolKeys = [
      'emergency_stop',
      'scheduled_publish_enabled',
      'auto_threads_enabled',
      'auto_facebook_enabled',
      'auto_collect_enabled',
      'auto_publish_master',
      'pipeline_test_mode',
      'free_only_mode',
      'ai_pause_on_quota',
    ];
    for (const [key, value] of Object.entries(body)) {
      if (boolKeys.includes(key)) {
        await setSetting(env, key, String(value) === 'true' || value === true ? 'true' : 'false');
      } else if (
        [
          'threads_daily_limit',
          'facebook_daily_limit',
          'ai_daily_limit',
          'collect_interval_minutes',
          'threads_min_interval_sec',
          'facebook_min_interval_sec',
          'ai_daily_cost_limit_usd',
          'workers_ai_daily_neuron_limit',
          'max_article_age_hours',
          'min_sources_for_verify',
        ].includes(key)
      ) {
        // Preserve explicit 0 (e.g. ai_daily_cost_limit_usd=0 means no paid spend).
        const n = Number(value);
        await setSetting(env, key, Number.isFinite(n) ? String(n) : '0');
      }
    }
    await writeAudit(env, 'settings_updated', body, 'admin');
    return json({ ok: true });
  }

  if (request.method === 'POST' && path === '/v1/admin/emergency-stop') {
    const body = await readJsonBody<{ enabled?: boolean }>(request);
    await setSetting(env, 'emergency_stop', body.enabled ? 'true' : 'false');
    await writeAudit(env, 'emergency_stop', { enabled: Boolean(body.enabled) }, 'admin');
    return json({ ok: true, emergencyStop: Boolean(body.enabled) });
  }

  return null;
}

async function handleLegacyThreads(request: Request, env: Env, path: string): Promise<Response | null> {
  if (request.method === 'POST' && path === '/v1/threads/test') {
    assertAdminAuthorized(request, env);
    const result = await publishTextPost(env, TEST_POST_TEXT);
    return json({ ok: true, mode: 'live', mocked: false, result });
  }
  if (request.method === 'POST' && path === '/v1/threads/publish') {
    assertAdminAuthorized(request, env);
    const body = await readJsonBody<{ text?: string }>(request);
    if (typeof body.text !== 'string') {
      throw new EngineError(400, 'invalid_text', 'JSON body must include string field "text".');
    }
    const result = await publishTextPost(env, body.text);
    return json({ ok: true, mode: 'live', mocked: false, result });
  }
  if (request.method === 'DELETE' && path.startsWith('/v1/threads/media/')) {
    assertAdminAuthorized(request, env);
    const mediaId = decodeURIComponent(path.slice('/v1/threads/media/'.length));
    try {
      const result = await deleteThreadsMedia(env, mediaId);
      return json({ ok: true, mocked: false, result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return json(
        {
          ok: false,
          deleted: false,
          error: message,
          manualDeleteUrl: `https://www.threads.net/@twtnc/post/${mediaId}`,
        },
        502,
      );
    }
  }
  return null;
}

async function handleFacebookRoutes(request: Request, env: Env, path: string): Promise<Response | null> {
  if (request.method === 'POST' && path === '/v1/facebook/test') {
    assertAdminAuthorized(request, env);
    const result = await publishPageFeedPost(env, FACEBOOK_TEST_POST_TEXT);
    return json({ ok: true, mode: 'live', mocked: false, result });
  }
  if (request.method === 'POST' && path === '/v1/facebook/publish') {
    assertAdminAuthorized(request, env);
    const body = await readJsonBody<{ text?: string; link?: string }>(request);
    if (typeof body.text !== 'string') {
      throw new EngineError(400, 'invalid_text', 'JSON body must include string field "text".');
    }
    const result = await publishPageFeedPost(env, body.text, body.link);
    return json({ ok: true, mode: 'live', mocked: false, result });
  }
  if (request.method === 'GET' && path === '/v1/facebook/status') {
    assertAdminAuthorized(request, env);
    return json({ ok: true, auth: await getFacebookAuthStatus(env) });
  }
  if (request.method === 'DELETE' && path.startsWith('/v1/facebook/posts/')) {
    assertAdminAuthorized(request, env);
    const postId = decodeURIComponent(path.slice('/v1/facebook/posts/'.length));
    try {
      const result = await deleteFacebookPost(env, postId);
      return json({ ok: true, mocked: false, result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return json(
        {
          ok: false,
          deleted: false,
          error: message,
          manualDeleteUrl: `https://www.facebook.com/${postId}`,
        },
        502,
      );
    }
  }
  return null;
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    try {
      if (request.method === 'OPTIONS') return optionsCors(request);

      const url = new URL(request.url);
      const path = pathOf(url);

      if (request.method === 'GET' && path === '/health') {
        return withCors(
          json({
            ok: true,
            service: 'tnc-engine',
            brand: env.BRAND_NAME,
            scheduledPublishEnabled: await isScheduledPublishEnabled(env),
            autoCollectEnabled: await isAutoCollectEnabled(env),
            autoPublishMaster: await isAutoPublishMasterEnabled(env),
            pipelineTestMode: await isPipelineTestMode(env),
            emergencyStop: await isEmergencyStopped(env),
            threadsTokenConfigured: Boolean(env.THREADS_ACCESS_TOKEN?.trim()),
            facebookConfigured: Boolean(
              env.FACEBOOK_PAGE_ID?.trim() && env.FACEBOOK_PAGE_ACCESS_TOKEN?.trim(),
            ),
            autoFacebookEnabled: (await getSetting(env, 'auto_facebook_enabled', 'false')) === 'true',
            adminTokenConfigured: Boolean(env.ENGINE_ADMIN_TOKEN?.trim()),
            workersAiConfigured: Boolean(env.AI),
            workersAiEnabled:
              (await getSetting(env, 'provider_workers_ai_enabled', 'false')) === 'true',
            freeOnlyMode: (await getSetting(env, 'free_only_mode', 'true')) !== 'false',
            accountIsolationMode:
              (await getSetting(env, 'account_isolation_mode', 'true')) !== 'false',
            database: Boolean(env.DB),
            queue: Boolean(env.JOB_QUEUE),
          }),
          request,
        );
      }

      const publicRes = await handlePublic(request, env, path);
      if (publicRes) return withCors(publicRes, request);

      if (path.startsWith('/v1/admin/')) {
        const adminRes = await handleAdmin(request, env, path);
        if (adminRes) return withCors(adminRes, request);
      }

      const threadsRes = await handleLegacyThreads(request, env, path);
      if (threadsRes) return withCors(threadsRes, request);

      const facebookRes = await handleFacebookRoutes(request, env, path);
      if (facebookRes) return withCors(facebookRes, request);

      if (env.ASSETS && (path === '/newsroom' || path.startsWith('/newsroom/'))) {
        const assetPath = path === '/newsroom' ? '/newsroom/index.html' : path;
        const assetReq = new Request(new URL(assetPath, url.origin), request);
        return env.ASSETS.fetch(assetReq);
      }

      if (env.ASSETS && (path === '/' || path === '/favicon.ico')) {
        return env.ASSETS.fetch(request);
      }

      return withCors(
        json(
          {
            ok: false,
            error: { code: 'not_found', message: `No route for ${request.method} ${path}` },
          },
          404,
        ),
        request,
      );
    } catch (error) {
      return withCors(errorResponse(error), request);
    }
  },

  async queue(batch: MessageBatch<QueueJob>, env: Env): Promise<void> {
    const budget = await loadRunBudget(env);
    let processed = 0;
    for (const message of batch.messages) {
      if (processed >= budget.queueJobsPerTick) {
        // Leave remaining messages for a later invocation instead of bursting.
        message.retry();
        continue;
      }
      try {
        const job = message.body;
        if (job.type === 'threads_publish') {
          await runThreadsPublishJob(env, job.articleId, job.socialPostId);
        } else if (job.type === 'facebook_publish') {
          // Facebook failures are swallowed inside the job — never fail website/Threads.
          await runFacebookPublishJob(env, job.articleId, job.socialPostId);
        } else if (job.type === 'retry_social') {
          const threadsPending = await listRetryableSocial(env, 'threads');
          // Process one Threads post per retry tick so min-interval soft-defer can work.
          for (const item of threadsPending.slice(0, 1)) {
            await runThreadsPublishJob(env, item.article_id, item.id);
          }
          const facebookPending = await listRetryableSocial(env, 'facebook');
          for (const item of facebookPending.slice(0, 1)) {
            await runFacebookPublishJob(env, item.article_id, item.id);
          }
        } else if (job.type === 'collect_sources' || job.type === 'run_pipeline') {
          const mode = job.mode || ((await isPipelineTestMode(env)) ? 'test' : 'live');
          await runPipeline(env, mode);
        } else if (job.type === 'seed_covers') {
          if (job.maxStore) await seedCoverStock(env, { maxStore: job.maxStore });
          else await maybeRefillCoverStock(env);
        }
        processed += 1;
        message.ack();
      } catch (error) {
        console.error('queue_job_failed', error);
        message.retry();
      }
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const collectOn = await isAutoCollectEnabled(env);
    const scheduledOn = await isScheduledPublishEnabled(env);
    const masterOn = await isAutoPublishMasterEnabled(env);
    const stopped = await isEmergencyStopped(env);
    const testMode = await isPipelineTestMode(env);

    if (stopped || !collectOn) {
      console.log(
        JSON.stringify({
          event: 'scheduled_noop',
          cron: controller.cron,
          collectOn,
          scheduledOn,
          masterOn,
          stopped,
        }),
      );
      return;
    }

    const isolation = await shouldSkipCronForIsolation(env);
    if (isolation.skip) {
      console.log(
        JSON.stringify({
          event: 'scheduled_isolation_skip',
          cron: controller.cron,
          reason: isolation.reason,
          minIntervalSec: isolation.minIntervalSec,
        }),
      );
      return;
    }

    // Collection can run in test mode without master publish switch.
    // Live production publish requires scheduled + master both true.
    const mode: 'live' | 'test' = !testMode && scheduledOn && masterOn ? 'live' : 'test';

    ctx.waitUntil(
      (async () => {
        await markCronPipelineStarted(env);
        await env.JOB_QUEUE.send({ type: 'run_pipeline', mode } satisfies QueueJob);
        // Drain deferred Threads posts between pipeline ticks (respects min interval).
        await env.JOB_QUEUE.send({ type: 'retry_social' } satisfies QueueJob);
        // Refill cover stock only when below threshold (avoid starving the news queue).
        await env.JOB_QUEUE.send({ type: 'seed_covers' } satisfies QueueJob);
        await writeJobRun(env, 'scheduled_tick', 'queued_pipeline', {
          cron: controller.cron,
          mode,
          isolationMinIntervalSec: isolation.minIntervalSec,
          socialRetryQueued: true,
          coverSeedQueued: true,
        });
      })(),
    );
  },
} satisfies ExportedHandler<Env, QueueJob>;
