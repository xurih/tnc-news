import { writeJobRun } from '../db/audit';
import { bumpMetric } from '../db/metrics';
import type { Env } from '../env';
import { newId, nowIso } from '../http';
import { itemFingerprint, normalizeTitle } from '../util/fingerprint';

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
}

function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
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

function parseRssItems(xml: string): Array<{ title: string; link: string; description: string; guid: string }> {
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
      return {
        title: stripTags(title),
        link: stripTags(link),
        description: stripTags(description).slice(0, 1200),
        guid: stripTags(guid),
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
    }));
}

async function collectTwse(source: SourceRow): Promise<CollectedItem[]> {
  // TWSE notice page is HTML; extract announcement-like anchors conservatively.
  const html = await fetchText(source.feed_url || 'https://www.twse.com.tw/rwd/zh/announcement/notice');
  const matches = [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].slice(0, 40);
  const items: CollectedItem[] = [];
  for (const m of matches) {
    const href = m[1];
    const title = stripTags(m[2]);
    if (!title || title.length < 8) continue;
    if (!/公告|注意|停止|交易|證券|上市|櫃/.test(title)) continue;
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
    });
    if (items.length >= 10) break;
  }
  return items;
}

export async function listEnabledSources(env: Env): Promise<SourceRow[]> {
  const res = await env.DB.prepare(
    `SELECT id, name, url, license, enabled, kind, feed_url, poll_minutes, category_hint
     FROM sources WHERE enabled = 1 AND COALESCE(kind, 'manual') != 'manual'`,
  ).all<SourceRow>();
  return res.results ?? [];
}

export async function collectFromSource(_env: Env, source: SourceRow): Promise<CollectedItem[]> {
  const kind = (source.kind || 'rss').toLowerCase();
  if (kind === 'rss') return collectRss(source);
  if (kind === 'twse') return collectTwse(source);
  return [];
}

export async function ingestCollectedItems(
  env: Env,
  items: CollectedItem[],
  opts: { isTest: boolean },
): Promise<{ inserted: number; deduped: number }> {
  let inserted = 0;
  let deduped = 0;
  const ts = nowIso();

  for (const item of items) {
    const fingerprint = await itemFingerprint({
      sourceId: item.sourceId,
      title: normalizeTitle(item.title),
      url: item.url,
      externalId: item.externalId,
    });
    const existing = await env.DB.prepare('SELECT id FROM source_items WHERE fingerprint = ?')
      .bind(fingerprint)
      .first();
    if (existing) {
      deduped += 1;
      continue;
    }

    // Cross-check near-duplicate published/draft titles.
    const near = await env.DB.prepare(
      `SELECT id FROM articles WHERE fingerprint = ? OR lower(title) = lower(?) LIMIT 1`,
    )
      .bind(fingerprint, item.title.trim())
      .first();
    if (near) {
      deduped += 1;
      await bumpMetric(env, 'deduped', 1);
      continue;
    }

    await env.DB.prepare(
      `INSERT INTO source_items (
        id, source_id, external_id, url, title, summary, raw_json, fingerprint,
        status, article_id, is_test, fetched_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', NULL, ?, ?, ?)`,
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
      )
      .run();
    inserted += 1;
    await bumpMetric(env, 'collected', 1);
  }

  return { inserted, deduped };
}

export async function markSourceResult(
  env: Env,
  sourceId: string,
  ok: boolean,
  error?: string,
): Promise<void> {
  if (ok) {
    await env.DB.prepare(
      `UPDATE sources SET last_success_at = ?, last_error = NULL, fail_count = 0, updated_at = ? WHERE id = ?`,
    )
      .bind(nowIso(), nowIso(), sourceId)
      .run();
  } else {
    await env.DB.prepare(
      `UPDATE sources SET last_error = ?, fail_count = COALESCE(fail_count, 0) + 1, updated_at = ? WHERE id = ?`,
    )
      .bind((error || 'unknown').slice(0, 500), nowIso(), sourceId)
      .run();
  }
}

export async function runCollection(
  env: Env,
  mode: 'live' | 'test',
): Promise<{ sources: number; inserted: number; deduped: number; errors: string[] }> {
  const sources = await listEnabledSources(env);
  let inserted = 0;
  let deduped = 0;
  const errors: string[] = [];

  for (const source of sources) {
    try {
      const items = await collectFromSource(env, source);
      const result = await ingestCollectedItems(env, items, { isTest: mode === 'test' });
      inserted += result.inserted;
      deduped += result.deduped;
      await markSourceResult(env, source.id, true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${source.id}: ${message}`);
      await markSourceResult(env, source.id, false, message);
    }
  }

  await writeJobRun(env, 'collect_sources', errors.length ? 'partial' : 'ok', {
    mode,
    sources: sources.length,
    inserted,
    deduped,
    errors,
  });

  return { sources: sources.length, inserted, deduped, errors };
}
