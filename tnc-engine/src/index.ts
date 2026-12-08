import { assertAdminAuthorized } from './auth';
import { writeAudit, writeJobRun } from './db/audit';
import {
  createArticle,
  getArticleBySlug,
  listArticles,
  setPinned,
  toPublicArticle,
  updateArticle,
  type ArticleInput,
} from './db/articles';
import {
  getSetting,
  isEmergencyStopped,
  isScheduledPublishEnabled,
  setSetting,
} from './db/settings';
import { listRetryableSocial, listSocialPosts } from './db/social';
import { EngineError, type Env, type QueueJob } from './env';
import { renderArticleHtml, renderNewsSitemap } from './html/article-page';
import {
  errorResponse,
  html,
  json,
  optionsCors,
  readJsonBody,
  withCors,
  xml,
} from './http';
import { publishArticle } from './services/publish';
import { runThreadsPublishJob } from './services/threads-job';
import { publishTextPost } from './threads';

const TEST_POST_TEXT =
  'TNC Engine Threads API connectivity test — posted by tnc-engine Worker (real API, not a mock).';

function pathOf(url: URL): string {
  return url.pathname.replace(/\/+$/, '') || '/';
}

async function handlePublic(request: Request, env: Env, path: string): Promise<Response | null> {
  if (request.method === 'GET' && path === '/v1/public/feed') {
    const rows = await listArticles(env, { status: 'published', limit: 100 });
    const news = rows.map((r) => {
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
    if (!row || row.status !== 'published') {
      throw new EngineError(404, 'article_not_found', 'Published article not found.');
    }
    return json({ ok: true, article: toPublicArticle(env, row, true) });
  }

  if (request.method === 'GET' && (path === '/sitemap-news.xml' || path === '/v1/public/sitemap-news.xml')) {
    const rows = await listArticles(env, { status: 'published', limit: 1000 });
    const articles = rows.map((r) => toPublicArticle(env, r));
    return xml(renderNewsSitemap(articles));
  }

  if (request.method === 'GET' && path.startsWith('/news/')) {
    const slug = decodeURIComponent(path.slice('/news/'.length));
    if (!slug || slug.includes('/')) return null;
    const row = await getArticleBySlug(env, slug);
    if (!row || row.status !== 'published') {
      return html('<!doctype html><title>Not Found</title><h1>找不到新聞</h1>', 404);
    }
    return html(renderArticleHtml(env, toPublicArticle(env, row, true)), 200, {
      'cache-control': 'public, max-age=60',
    });
  }

  return null;
}

async function handleAdmin(request: Request, env: Env, path: string): Promise<Response | null> {
  assertAdminAuthorized(request, env);

  if (request.method === 'GET' && path === '/v1/admin/overview') {
    const published = await listArticles(env, { status: 'published', limit: 500 });
    const drafts = await listArticles(env, { status: 'draft', limit: 500 });
    const review = await listArticles(env, { status: 'review', limit: 500 });
    const social = await listSocialPosts(env, 20);
    const jobs = await env.DB.prepare(
      `SELECT * FROM job_runs ORDER BY created_at DESC LIMIT 20`,
    ).all();
    return json({
      ok: true,
      overview: {
        publishedCount: published.length,
        draftCount: drafts.length,
        reviewCount: review.length,
        emergencyStop: await isEmergencyStopped(env),
        scheduledPublishEnabled: await isScheduledPublishEnabled(env),
        autoThreadsEnabled: (await getSetting(env, 'auto_threads_enabled', 'true')) === 'true',
        threadsTokenConfigured: Boolean(env.THREADS_ACCESS_TOKEN?.trim()),
        instagramConnected: false,
        facebookConnected: false,
      },
      recentSocial: social,
      recentJobs: jobs.results ?? [],
    });
  }

  if (request.method === 'GET' && path === '/v1/admin/articles') {
    const url = new URL(request.url);
    const status = (url.searchParams.get('status') || 'all') as ArticleInput['status'] | 'all';
    const rows = await listArticles(env, {
      status: status === 'all' ? 'all' : status,
      limit: 200,
    });
    return json({
      ok: true,
      articles: rows.map((r) => toPublicArticle(env, r, true)),
    });
  }

  if (request.method === 'POST' && path === '/v1/admin/articles') {
    const body = await readJsonBody<ArticleInput>(request);
    const row = await createArticle(env, body);
    await writeAudit(env, 'article_created', { id: row.id, slug: row.slug }, 'admin');
    return json({ ok: true, article: toPublicArticle(env, row, true) }, 201);
  }

  if (request.method === 'PATCH' && path.startsWith('/v1/admin/articles/')) {
    const id = path.slice('/v1/admin/articles/'.length).split('/')[0];
    if (path.endsWith('/publish')) {
      const result = await publishArticle(env, id);
      return json({ ok: true, ...result, mocked: false });
    }
    if (path.endsWith('/pin')) {
      const body = await readJsonBody<{ pinned?: boolean }>(request);
      const row = await setPinned(env, id, Boolean(body.pinned));
      await writeAudit(env, body.pinned ? 'article_pinned' : 'article_unpinned', { id }, 'admin');
      return json({ ok: true, article: toPublicArticle(env, row, true) });
    }
    const body = await readJsonBody<Partial<ArticleInput>>(request);
    const row = await updateArticle(env, id, body);
    await writeAudit(env, 'article_updated', { id, status: row.status }, 'admin');
    return json({ ok: true, article: toPublicArticle(env, row, true) });
  }

  if (request.method === 'GET' && path === '/v1/admin/social') {
    return json({ ok: true, posts: await listSocialPosts(env, 100) });
  }

  if (request.method === 'GET' && path === '/v1/admin/sources') {
    const res = await env.DB.prepare('SELECT * FROM sources ORDER BY created_at ASC').all();
    return json({ ok: true, sources: res.results ?? [] });
  }

  if (request.method === 'GET' && path === '/v1/admin/jobs') {
    const res = await env.DB.prepare(
      `SELECT * FROM job_runs ORDER BY created_at DESC LIMIT 100`,
    ).all();
    return json({ ok: true, jobs: res.results ?? [] });
  }

  if (request.method === 'GET' && path === '/v1/admin/settings') {
    const res = await env.DB.prepare('SELECT key, value, updated_at FROM system_settings').all();
    return json({ ok: true, settings: res.results ?? [] });
  }

  if (request.method === 'POST' && path === '/v1/admin/settings') {
    const body = await readJsonBody<Record<string, string | boolean | number>>(request);
    for (const [key, value] of Object.entries(body)) {
      if (['emergency_stop', 'scheduled_publish_enabled', 'auto_threads_enabled'].includes(key)) {
        await setSetting(env, key, String(value) === 'true' || value === true ? 'true' : 'false');
      } else if (key === 'threads_daily_limit') {
        await setSetting(env, key, String(Number(value) || 50));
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
            emergencyStop: await isEmergencyStopped(env),
            threadsTokenConfigured: Boolean(env.THREADS_ACCESS_TOKEN?.trim()),
            adminTokenConfigured: Boolean(env.ENGINE_ADMIN_TOKEN?.trim()),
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
    for (const message of batch.messages) {
      try {
        const job = message.body;
        if (job.type === 'threads_publish') {
          await runThreadsPublishJob(env, job.articleId, job.socialPostId);
        } else if (job.type === 'retry_social') {
          const pending = await listRetryableSocial(env);
          for (const item of pending) {
            await runThreadsPublishJob(env, item.article_id, item.id);
          }
        } else if (job.type === 'collect_sources') {
          await writeJobRun(env, 'collect_sources', 'skipped', {
            reason: 'collector not enabled until acceptance',
          });
        }
        message.ack();
      } catch (error) {
        console.error('queue_job_failed', error);
        message.retry();
      }
    }
  },

  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const enabled = await isScheduledPublishEnabled(env);
    if (!enabled || (await isEmergencyStopped(env))) {
      console.log(
        JSON.stringify({
          event: 'scheduled_noop',
          cron: controller.cron,
          enabled,
          emergencyStop: await isEmergencyStopped(env),
        }),
      );
      return;
    }

    // Future automation: enqueue collect/edit/publish. Keep disabled until acceptance.
    ctx.waitUntil(
      (async () => {
        await env.JOB_QUEUE.send({ type: 'retry_social' } satisfies QueueJob);
        await writeJobRun(env, 'scheduled_tick', 'queued_retry_social', { cron: controller.cron });
      })(),
    );
  },
} satisfies ExportedHandler<Env, QueueJob>;
