import { writeJobRun } from '../db/audit';
import { bumpMetric } from '../db/metrics';
import type { Env } from '../env';
import { newId, nowIso } from '../http';
import { eventKeyFromTitle } from '../util/event-key';
import { itemFingerprint, normalizeTitle } from '../util/fingerprint';
import { parseSourcePublishedAt } from '../util/time';

export interface SourceRow {
  id: string;
  name: string;
  url: string | null;
  license: string | null;
  enabled: number;
  kind: string | null;
  feed_url: string | null;
  poll_minutes: number | null;
  category_hint: string | null;
  reuse_policy: string | null;
  next_poll_at: string | null;
  max_concurrency: number | null;
  retry_max: number | null;
  fail_count: number | null;
  sector: string | null;
}

export interface CollectedItem {
  sourceId: string;
  sourceName: string;
  title: string;
  summary: string;
  url: string | null;
  externalId: string | null;
  categoryHint: string | null;
  license: string | null;
  reusePolicy: string | null;
  publishedAt: string | null;
  imageUrl: string | null;
  imageLicense: string | null;
}

function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      try {
        return String.fromCodePoint(Number.parseInt(h, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try {
        return String.fromCodePoint(Number.parseInt(d, 10));
      } catch {
        return '';
      }
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .trim();
}

function stripTags(html: string): string {
  return decodeXml(html)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssItems(xml: string): Array<{
  title: string;
  link: string;
  description: string;
  guid: string;
  pubDate: string | null;
  imageUrl: string | null;
}> {
  const chunks = xml.split(/<item[\s>]/i).slice(1);
  const alt = chunks.length ? chunks : xml.split(/<entry[\s>]/i).slice(1);
  return alt
    .map((chunk) => {
      const title = (chunk.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
      const link =
        (chunk.match(/<link[^>]*href=["']([^"']+)["']/i) || [])[1] ||
        (chunk.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1] ||
        '';
      const description =
        (chunk.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1] ||
        (chunk.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i) || [])[1] ||
        (chunk.match(/<content[^>]*>([\s\S]*?)<\/content>/i) || [])[1] ||
        '';
      const guid =
        (chunk.match(/<guid[^>]*>([\s\S]*?)<\/guid>/i) || [])[1] ||
        (chunk.match(/<id[^>]*>([\s\S]*?)<\/id>/i) || [])[1] ||
        link;
      const pubDate =
        (chunk.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1] ||
        (chunk.match(/<published[^>]*>([\s\S]*?)<\/published>/i) || [])[1] ||
        (chunk.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i) || [])[1] ||
        (chunk.match(/<dc:date[^>]*>([\s\S]*?)<\/dc:date>/i) || [])[1] ||
        null;
      const imageUrl =
        (chunk.match(/<media:content[^>]+url=["']([^"']+)["']/i) || [])[1] ||
        (chunk.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]*type=["']image/i) || [])[1] ||
        (chunk.match(/<img[^>]+src=["']([^"']+)["']/i) || [])[1] ||
        null;
      return {
        title: stripTags(title),
        link: stripTags(link),
        description: stripTags(description).slice(0, 4000),
        guid: stripTags(guid),
        pubDate: pubDate ? stripTags(pubDate) : null,
        imageUrl,
      };
    })
    .filter((i) => i.title);
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      'user-agent': 'TNC-NewsBot/1.0 (+https://taiwannc.com; news desk)',
      accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, */*',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return await res.text();
}

async function withRetry<T>(fn: () => Promise<T>, retries: number): Promise<T> {
  let last: unknown;
  const max = Math.max(1, retries);
  for (let i = 0; i < max; i++) {
    try {
      return await fn();
    } catch (error) {
      last = error;
      if (i < max - 1) {
        await new Promise((r) => setTimeout(r, 400 * (i + 1) * (i + 1)));
      }
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

async function collectRss(source: SourceRow): Promise<CollectedItem[]> {
  if (!source.feed_url) return [];
  const xml = await fetchText(source.feed_url);
  return parseRssItems(xml)
    .slice(0, 20)
    .map((item) => ({
      sourceId: source.id,
      sourceName: source.name,
      title: item.title,
      summary: item.description,
      url: item.link || null,
      externalId: item.guid || null,
      categoryHint: source.category_hint,
      license: source.license,
      reusePolicy: source.reuse_policy,
      publishedAt: parseSourcePublishedAt(item.pubDate),
      imageUrl: item.imageUrl,
      imageLicense: source.reuse_policy === 'ogdl' ? 'ogdl' : null,
    }));
}

async function collectTwse(source: SourceRow): Promise<CollectedItem[]> {
  const html = await fetchText(source.feed_url || 'https://www.twse.com.tw/rwd/zh/announcement/notice');
  const matches = [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].slice(0, 40);
  const items: CollectedItem[] = [];
  for (const m of matches) {
    const href = m[1];
    const title = stripTags(m[2]);
    if (!title || title.length < 8) continue;
    if (!/公告|注意|停止|交易|證券|上市|櫃|新聞/.test(title)) continue;
    const url = href.startsWith('http') ? href : `https://www.twse.com.tw${href}`;
    items.push({
      sourceId: source.id,
      sourceName: source.name,
      title,
      summary: title,
      url,
      externalId: url,
      categoryHint: source.category_hint || '生活',
      license: source.license,
      reusePolicy: source.reuse_policy,
      publishedAt: null,
      imageUrl: null,
      imageLicense: null,
    });
    if (items.length >= 10) break;
  }
  return items;
}

async function collectHtmlList(source: SourceRow): Promise<CollectedItem[]> {
  if (!source.feed_url) return [];
  const html = await fetchText(source.feed_url);
  const base = new URL(source.feed_url);
  const matches = [
    ...html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi),
  ].slice(0, 120);
  const items: CollectedItem[] = [];
  const seen = new Set<string>();

  for (const m of matches) {
    const href = m[1];
    const title = stripTags(m[2]);
    if (!title || title.length < 10 || title.length > 120) continue;
    if (/^(首頁|回上頁|更多|下一頁|上一頁|Home|More|RSS|English)$/i.test(title)) continue;
    // Reject social share chrome / UI widgets scraped as "news".
    if (/分享到|分享至|另開新視窗|facebook|twitter|google\+|plurk|line分享|列印|友善列印|轉寄好友|按Enter/i.test(title)) {
      continue;
    }
    if (/隱私權|網站地圖|全球資訊網|會員登入|忘記密碼|無障礙|browser.*not.*support|attris\[/i.test(title)) {
      continue;
    }
    if (!/新聞|公告|發布|說明|啟動|通過|核定|警|災|交通|政策|會議|聲明|訊息|注意|開幕|宣導|明細|原則|名單/.test(title) &&
        title.length < 16) {
      continue;
    }
    let url: string;
    try {
      if (/^javascript:/i.test(href) || href.startsWith('#')) continue;
      url = href.startsWith('http') ? href : new URL(href, base).toString();
      if (/^javascript:/i.test(url)) continue;
    } catch {
      continue;
    }
    const key = normalizeTitle(title);
    if (seen.has(key)) continue;
    seen.add(key);

    // Try to find a nearby date in surrounding HTML window.
    const idx = html.indexOf(m[0]);
    const window = html.slice(Math.max(0, idx - 120), idx + m[0].length + 160);
    const dateMatch =
      window.match(/\d{4}[./\-]\d{1,2}[./\-]\d{1,2}/) ||
      window.match(/\d{2,3}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/) ||
      window.match(/\d{1,2}\s*月\s*\d{1,2}\s*日/);

    items.push({
      sourceId: source.id,
      sourceName: source.name,
      title,
      summary: title,
      url,
      externalId: url,
      categoryHint: source.category_hint,
      license: source.license,
      reusePolicy: source.reuse_policy,
      publishedAt: parseSourcePublishedAt(dateMatch?.[0] || null),
      imageUrl: null,
      imageLicense: null,
    });
    if (items.length >= 12) break;
  }
  return items;
}

export async function listDueSources(env: Env, limit = 12): Promise<SourceRow[]> {
  const now = nowIso();
  const res = await env.DB.prepare(
    `SELECT id, name, url, license, enabled, kind, feed_url, poll_minutes, category_hint,
            reuse_policy, next_poll_at, max_concurrency, retry_max, fail_count, sector
     FROM sources
     WHERE enabled = 1
       AND COALESCE(kind, 'manual') != 'manual'
       AND (next_poll_at IS NULL OR next_poll_at <= ?)
     ORDER BY COALESCE(next_poll_at, '1970-01-01') ASC, fail_count ASC
     LIMIT ?`,
  )
    .bind(now, limit)
    .all<SourceRow>();
  return res.results ?? [];
}

export async function listEnabledSources(env: Env): Promise<SourceRow[]> {
  const res = await env.DB.prepare(
    `SELECT id, name, url, license, enabled, kind, feed_url, poll_minutes, category_hint,
            reuse_policy, next_poll_at, max_concurrency, retry_max, fail_count, sector
     FROM sources WHERE enabled = 1 AND COALESCE(kind, 'manual') != 'manual'`,
  ).all<SourceRow>();
  return res.results ?? [];
}

export async function collectFromSource(
  _env: Env,
  source: SourceRow,
  retryOverride?: number,
): Promise<CollectedItem[]> {
  const kind = (source.kind || 'rss').toLowerCase();
  const retries = Math.max(1, retryOverride ?? source.retry_max ?? 2);
  return withRetry(async () => {
    if (kind === 'rss') return collectRss(source);
    if (kind === 'twse') return collectTwse(source);
    if (kind === 'html_list') return collectHtmlList(source);
    return [];
  }, retries);
}

export async function ingestCollectedItems(
  env: Env,
  items: CollectedItem[],
  opts: { isTest: boolean },
): Promise<{ inserted: number; deduped: number; merged: number }> {
  let inserted = 0;
  let deduped = 0;
  let merged = 0;
  const ts = nowIso();
  const metricPrefix = opts.isTest ? 'test_' : '';

  for (const item of items) {
    // headline_only sources are still ingested for event matching, but never become primary articles alone.
    // Lane-scoped fingerprint so test/prod never collide or pollute each other.
    const fingerprint = await itemFingerprint({
      sourceId: `${opts.isTest ? 'test' : 'live'}:${item.sourceId}`,
      title: normalizeTitle(item.title),
      url: item.url,
      externalId: item.externalId,
    });

    // Strict isolation: fingerprints are unique globally; also check same lane.
    const existing = await env.DB.prepare(
      `SELECT id, is_test FROM source_items WHERE fingerprint = ?`,
    )
      .bind(fingerprint)
      .first<{ id: string; is_test: number }>();
    if (existing) {
      deduped += 1;
      continue;
    }

    const eventKey = await eventKeyFromTitle(item.title, item.publishedAt);
    const nearEvent = await env.DB.prepare(
      `SELECT id, article_id FROM source_items
       WHERE event_key = ? AND is_test = ? AND status IN ('edited','published','deduped')
       LIMIT 1`,
    )
      .bind(eventKey, opts.isTest ? 1 : 0)
      .first<{ id: string; article_id: string | null }>();

    if (nearEvent?.article_id) {
      // Semantic merge: attach as corroborating source to existing article lane.
      await env.DB.prepare(
        `INSERT INTO source_items (
          id, source_id, external_id, url, title, summary, raw_json, fingerprint,
          status, article_id, is_test, fetched_at, updated_at, published_at, event_key, image_url, image_license
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'deduped', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          newId('sit'),
          item.sourceId,
          item.externalId,
          item.url,
          item.title,
          item.summary,
          JSON.stringify(item),
          fingerprint,
          nearEvent.article_id,
          opts.isTest ? 1 : 0,
          ts,
          ts,
          item.publishedAt,
          eventKey,
          item.imageUrl,
          item.imageLicense,
        )
        .run();
      merged += 1;
      await bumpMetric(env, `${metricPrefix}deduped`, 1);
      continue;
    }

    const nearArticle = await env.DB.prepare(
      `SELECT id FROM articles WHERE fingerprint = ? AND COALESCE(is_test, 0) = ? LIMIT 1`,
    )
      .bind(fingerprint, opts.isTest ? 1 : 0)
      .first();
    if (nearArticle) {
      deduped += 1;
      await bumpMetric(env, `${metricPrefix}deduped`, 1);
      continue;
    }

    await env.DB.prepare(
      `INSERT INTO source_items (
        id, source_id, external_id, url, title, summary, raw_json, fingerprint,
        status, article_id, is_test, fetched_at, updated_at, published_at, event_key, image_url, image_license
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', NULL, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        newId('sit'),
        item.sourceId,
        item.externalId,
        item.url,
        item.title,
        item.summary,
        JSON.stringify(item),
        fingerprint,
        opts.isTest ? 1 : 0,
        ts,
        ts,
        item.publishedAt,
        eventKey,
        item.imageUrl,
        item.imageLicense,
      )
      .run();
    inserted += 1;
    await bumpMetric(env, `${metricPrefix}collected`, 1);
  }

  return { inserted, deduped, merged };
}

export async function markSourceResult(
  env: Env,
  source: SourceRow,
  ok: boolean,
  error?: string,
): Promise<void> {
  const pollMin = Math.max(5, source.poll_minutes || 60);
  // Back off on failures: poll_minutes * 2^min(fail,3)
  const failCount = ok ? 0 : (source.fail_count || 0) + 1;
  const backoffMult = ok ? 1 : Math.min(8, 2 ** Math.min(failCount, 3));
  const next = new Date(Date.now() + pollMin * backoffMult * 60_000).toISOString();
  const ts = nowIso();

  if (ok) {
    await env.DB.prepare(
      `UPDATE sources SET last_success_at = ?, last_error = NULL, fail_count = 0,
       next_poll_at = ?, updated_at = ? WHERE id = ?`,
    )
      .bind(ts, next, ts, source.id)
      .run();
  } else {
    await env.DB.prepare(
      `UPDATE sources SET last_error = ?, fail_count = ?, next_poll_at = ?, updated_at = ? WHERE id = ?`,
    )
      .bind((error || 'unknown').slice(0, 500), failCount, next, ts, source.id)
      .run();
  }
}

/** Bound concurrency without flooding origins. */
async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let i = 0;
  const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function runCollection(
  env: Env,
  mode: 'live' | 'test',
  opts: { allDue?: boolean; sourceLimit?: number; concurrency?: number; retryMax?: number } = {},
): Promise<{ sources: number; inserted: number; deduped: number; merged: number; errors: string[] }> {
  // Isolation defaults: small batches so shared-account Workers/D1 are not flooded.
  const sourceLimit = Math.min(opts.sourceLimit ?? 4, 8);
  const concurrency = Math.min(opts.concurrency ?? 1, 2);
  const sources = opts.allDue
    ? await listDueSources(env, sourceLimit)
    : await listDueSources(env, sourceLimit);

  let inserted = 0;
  let deduped = 0;
  let merged = 0;
  const errors: string[] = [];
  const metricPrefix = mode === 'test' ? 'test_' : '';

  const outcomes = await mapPool(sources, concurrency, async (source) => {
    try {
      const items = await collectFromSource(env, source, opts.retryMax);
      const result = await ingestCollectedItems(env, items, { isTest: mode === 'test' });
      await markSourceResult(env, source, true);
      return { ok: true as const, result, sourceId: source.id };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await markSourceResult(env, source, false, message);
      return { ok: false as const, message, sourceId: source.id };
    }
  });

  for (const out of outcomes) {
    if (out.ok) {
      inserted += out.result.inserted;
      deduped += out.result.deduped;
      merged += out.result.merged;
    } else {
      errors.push(`${out.sourceId}: ${out.message}`);
      await bumpMetric(env, `${metricPrefix}collect_errors`, 1);
    }
  }

  await writeJobRun(env, 'collect_sources', errors.length ? 'partial' : 'ok', {
    mode,
    sources: sources.length,
    inserted,
    deduped,
    merged,
    errors,
  });

  return { sources: sources.length, inserted, deduped, merged, errors };
}
