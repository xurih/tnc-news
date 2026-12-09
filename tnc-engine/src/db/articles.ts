import { EngineError, type ArticleRecord, type ArticleStatus, type Env, type PublicArticle } from '../env';
import { newId, nowIso } from '../http';
import { ensureUniqueSlug, slugify } from '../slug';

export interface ArticleInput {
  title: string;
  excerpt?: string;
  content?: string;
  coverUrl?: string | null;
  coverLicense?: string | null;
  category: string;
  tags?: string[];
  sourceName?: string | null;
  sourceUrl?: string | null;
  author?: string;
  status?: ArticleStatus;
  pinned?: boolean;
  sensitive?: boolean;
  isTest?: boolean;
  riskLevel?: string;
  fingerprint?: string | null;
  pipelineRunId?: string | null;
  sourcePublishedAt?: string | null;
  eventId?: string | null;
  verificationStatus?: string | null;
  slug?: string;
  seoTitle?: string | null;
  seoDescription?: string | null;
  ogImage?: string | null;
}

function siteUrl(env: Env): string {
  return (env.SITE_PUBLIC_URL || 'https://taiwannc.com').replace(/\/$/, '');
}

export function toPublicArticle(env: Env, row: ArticleRecord, includeContent = false): PublicArticle {
  let tags: string[] = [];
  try {
    tags = JSON.parse(row.tags_json || '[]') as string[];
  } catch {
    tags = [];
  }
  const url = `${siteUrl(env)}/news/${encodeURIComponent(row.slug)}`;
  const base: PublicArticle = {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    image: row.cover_url,
    category: row.category,
    tags,
    sourceName: row.source_name,
    sourceUrl: row.source_url,
    author: row.author,
    status: row.status,
    pinned: row.pinned === 1,
    isTest: row.is_test === 1,
    // Prefer original source publish time so stale stories never sort as fresh headlines.
    date: row.source_published_at || row.published_at || row.created_at,
    sourcePublishedAt: row.source_published_at || null,
    verificationStatus: row.verification_status || null,
    updatedAt: row.updated_at,
    url,
    seoTitle: row.seo_title || row.title,
    seoDescription: row.seo_description || row.excerpt,
    ogImage: row.og_image || row.cover_url,
  };
  if (includeContent) base.content = row.content;
  return base;
}

export async function listArticles(
  env: Env,
  opts: {
    status?: ArticleStatus | 'all';
    category?: string;
    limit?: number;
    includeTest?: boolean;
    onlyTest?: boolean;
  } = {},
): Promise<ArticleRecord[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (opts.status && opts.status !== 'all') {
    clauses.push('status = ?');
    binds.push(opts.status);
  }
  if (opts.category) {
    clauses.push('category = ?');
    binds.push(opts.category);
  }
  if (opts.onlyTest) {
    clauses.push('is_test = 1');
  } else if (!opts.includeTest) {
    clauses.push('COALESCE(is_test, 0) = 0');
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const sql = `SELECT * FROM articles ${where}
    ORDER BY pinned DESC, COALESCE(source_published_at, published_at, created_at) DESC
    LIMIT ?`;
  binds.push(limit);
  const res = await env.DB.prepare(sql)
    .bind(...binds)
    .all<ArticleRecord>();
  return res.results ?? [];
}

export async function getArticleById(env: Env, id: string): Promise<ArticleRecord | null> {
  return (
    (await env.DB.prepare('SELECT * FROM articles WHERE id = ?').bind(id).first<ArticleRecord>()) ?? null
  );
}

export async function getArticleBySlug(env: Env, slug: string): Promise<ArticleRecord | null> {
  return (
    (await env.DB.prepare('SELECT * FROM articles WHERE slug = ?').bind(slug).first<ArticleRecord>()) ??
    null
  );
}

export async function requireArticle(env: Env, id: string): Promise<ArticleRecord> {
  const row = await getArticleById(env, id);
  if (!row) throw new EngineError(404, 'article_not_found', `Article ${id} not found.`);
  return row;
}

async function existingSlugs(env: Env): Promise<Set<string>> {
  const res = await env.DB.prepare('SELECT slug FROM articles').all<{ slug: string }>();
  return new Set((res.results ?? []).map((r) => r.slug));
}

function autoSeo(input: ArticleInput): { seoTitle: string; seoDescription: string } {
  const seoTitle = (input.seoTitle || input.title).trim().slice(0, 70);
  const seoDescription = (input.seoDescription || input.excerpt || input.title).trim().slice(0, 160);
  return { seoTitle, seoDescription };
}

export async function createArticle(env: Env, input: ArticleInput): Promise<ArticleRecord> {
  if (!input.title?.trim()) throw new EngineError(400, 'invalid_title', 'Title is required.');
  if (!input.category?.trim()) throw new EngineError(400, 'invalid_category', 'Category is required.');

  const id = newId('art');
  const slugs = await existingSlugs(env);
  const slug = ensureUniqueSlug(slugify(input.slug || input.title), slugs);
  const ts = nowIso();
  const status: ArticleStatus = input.status ?? 'draft';
  const { seoTitle, seoDescription } = autoSeo(input);
  const excerpt = (input.excerpt || '').trim();
  const content = (input.content || '').trim();

  await env.DB.prepare(
    `INSERT INTO articles (
      id, slug, title, excerpt, content, cover_url, category, tags_json,
      source_name, source_url, author, status, pinned, sensitive,
      is_test, risk_level, pipeline_run_id, fingerprint,
      published_at, created_at, updated_at, seo_title, seo_description, og_image,
      source_published_at, event_id, verification_status, cover_license
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      slug,
      input.title.trim(),
      excerpt,
      content,
      input.coverUrl ?? null,
      input.category.trim(),
      JSON.stringify(input.tags ?? []),
      input.sourceName ?? null,
      input.sourceUrl ?? null,
      (input.author || 'TNC 編輯').trim(),
      status,
      input.pinned ? 1 : 0,
      input.sensitive ? 1 : 0,
      input.isTest ? 1 : 0,
      input.riskLevel || 'normal',
      input.pipelineRunId ?? null,
      input.fingerprint ?? null,
      status === 'published' ? ts : null,
      ts,
      ts,
      seoTitle,
      seoDescription,
      input.ogImage ?? input.coverUrl ?? null,
      input.sourcePublishedAt ?? null,
      input.eventId ?? null,
      input.verificationStatus ?? 'unverified',
      input.coverLicense ?? null,
    )
    .run();

  return requireArticle(env, id);
}

export async function updateArticle(
  env: Env,
  id: string,
  patch: Partial<ArticleInput>,
): Promise<ArticleRecord> {
  const current = await requireArticle(env, id);
  const title = patch.title?.trim() ?? current.title;
  const category = patch.category?.trim() ?? current.category;
  const excerpt = patch.excerpt !== undefined ? patch.excerpt.trim() : current.excerpt;
  const content = patch.content !== undefined ? patch.content.trim() : current.content;
  const coverUrl = patch.coverUrl !== undefined ? patch.coverUrl : current.cover_url;
  const tags = patch.tags ?? (JSON.parse(current.tags_json || '[]') as string[]);
  const author = patch.author?.trim() ?? current.author;
  const status = patch.status ?? current.status;
  const pinned = patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : current.pinned;
  const sensitive = patch.sensitive !== undefined ? (patch.sensitive ? 1 : 0) : current.sensitive;
  const sourceName = patch.sourceName !== undefined ? patch.sourceName : current.source_name;
  const sourceUrl = patch.sourceUrl !== undefined ? patch.sourceUrl : current.source_url;
  const seoTitle = patch.seoTitle !== undefined ? patch.seoTitle : current.seo_title;
  const seoDescription =
    patch.seoDescription !== undefined ? patch.seoDescription : current.seo_description;
  const ogImage = patch.ogImage !== undefined ? patch.ogImage : current.og_image;
  const coverLicense =
    patch.coverLicense !== undefined ? patch.coverLicense : current.cover_license;
  const sourcePublishedAt =
    patch.sourcePublishedAt !== undefined
      ? patch.sourcePublishedAt
      : current.source_published_at;
  const eventId = patch.eventId !== undefined ? patch.eventId : current.event_id;
  const verificationStatus =
    patch.verificationStatus !== undefined
      ? patch.verificationStatus
      : current.verification_status;

  let slug = current.slug;
  if (patch.slug && patch.slug !== current.slug) {
    const slugs = await existingSlugs(env);
    slugs.delete(current.slug);
    slug = ensureUniqueSlug(slugify(patch.slug), slugs);
  }

  let publishedAt = current.published_at;
  if (status === 'published' && current.status !== 'published') {
    publishedAt = nowIso();
  }
  if (status === 'retracted' || status === 'draft' || status === 'review') {
    // keep published_at history for audit; public queries filter by status
  }

  const ts = nowIso();
  await env.DB.prepare(
    `UPDATE articles SET
      slug = ?, title = ?, excerpt = ?, content = ?, cover_url = ?, category = ?, tags_json = ?,
      source_name = ?, source_url = ?, author = ?, status = ?, pinned = ?, sensitive = ?,
      published_at = ?, updated_at = ?, seo_title = ?, seo_description = ?, og_image = ?,
      cover_license = ?, source_published_at = ?, event_id = ?, verification_status = ?
     WHERE id = ?`,
  )
    .bind(
      slug,
      title,
      excerpt,
      content,
      coverUrl,
      category,
      JSON.stringify(tags),
      sourceName,
      sourceUrl,
      author,
      status,
      pinned,
      sensitive,
      publishedAt,
      ts,
      seoTitle || title,
      seoDescription || excerpt || title,
      ogImage || coverUrl,
      coverLicense,
      sourcePublishedAt,
      eventId,
      verificationStatus || 'unverified',
      id,
    )
    .run();

  return requireArticle(env, id);
}

export async function setPinned(env: Env, id: string, pinned: boolean): Promise<ArticleRecord> {
  await requireArticle(env, id);
  await env.DB.prepare('UPDATE articles SET pinned = ?, updated_at = ? WHERE id = ?')
    .bind(pinned ? 1 : 0, nowIso(), id)
    .run();
  return requireArticle(env, id);
}

export async function retractArticle(env: Env, id: string): Promise<ArticleRecord> {
  await requireArticle(env, id);
  await env.DB.prepare(
    `UPDATE articles SET status = 'retracted', pinned = 0, updated_at = ? WHERE id = ?`,
  )
    .bind(nowIso(), id)
    .run();
  return requireArticle(env, id);
}

export async function findByFingerprint(
  env: Env,
  fingerprint: string,
  isTest?: boolean,
): Promise<ArticleRecord | null> {
  if (isTest === undefined) {
    return (
      (await env.DB.prepare('SELECT * FROM articles WHERE fingerprint = ? LIMIT 1')
        .bind(fingerprint)
        .first<ArticleRecord>()) ?? null
    );
  }
  return (
    (await env.DB.prepare(
      'SELECT * FROM articles WHERE fingerprint = ? AND COALESCE(is_test, 0) = ? LIMIT 1',
    )
      .bind(fingerprint, isTest ? 1 : 0)
      .first<ArticleRecord>()) ?? null
  );
}
