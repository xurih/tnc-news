import type { Env } from '../env';
import { newId, nowIso } from '../http';
import { getSetting, setSetting } from '../db/settings';
import { writeJobRun } from '../db/audit';

export interface CoverStockRow {
  id: string;
  provider: string;
  source_url: string;
  landing_url: string | null;
  title: string | null;
  license: string;
  attribution: string | null;
  category_hint: string | null;
  keywords: string | null;
  r2_key: string | null;
  status: string;
}

interface CandidateImage {
  provider: 'wikimedia' | 'openverse';
  sourceUrl: string;
  landingUrl: string;
  title: string;
  license: string;
  attribution: string;
  categoryHint: string;
  keywords: string;
  width?: number;
  height?: number;
  mime?: string;
}

const UA = 'TNC-NewsBot/1.0 (+https://taiwannc.com; cover-stock)';

/** Large bilingual seed catalog — Taiwan news / civic / weather / infra topics. */
export const COVER_SEED_QUERIES: Array<{ q: string; category: string; keywords: string }> = [
  { q: 'Taiwan Taipei city skyline', category: '社會', keywords: '台北,城市,台灣' },
  { q: 'Taiwan Kaohsiung harbor', category: '社會', keywords: '高雄,港口,台灣' },
  { q: 'Taiwan countryside rice field', category: '社會', keywords: '農村,台灣,田' },
  { q: 'Taiwan night market', category: '娛樂', keywords: '夜市,美食,台灣' },
  { q: 'Taiwan high speed rail', category: '交通', keywords: '高鐵,交通,台灣' },
  { q: 'Taiwan MRT metro', category: '交通', keywords: '捷運,交通,台灣' },
  { q: 'Taiwan highway traffic', category: '交通', keywords: '高速公路,交通' },
  { q: 'Taiwan airport terminal', category: '交通', keywords: '機場,交通' },
  { q: 'Taiwan typhoon rain storm', category: '社會', keywords: '颱風,風雨,災害' },
  { q: 'Taiwan earthquake damage', category: '社會', keywords: '地震,災害' },
  { q: 'Taiwan flood rescue', category: '社會', keywords: '水災,救災' },
  { q: 'Pacific typhoon satellite', category: '國際', keywords: '颱風,衛星,氣象' },
  { q: 'Taiwan weather radar clouds', category: '社會', keywords: '氣象,天氣' },
  { q: 'Taiwan parliament Legislative Yuan', category: '政治', keywords: '立法院,政治' },
  { q: 'Presidential Office Building Taipei', category: '政治', keywords: '總統府,政治' },
  { q: 'Taiwan diplomacy meeting', category: '政治', keywords: '外交,政治' },
  { q: 'Taiwan flag ceremony', category: '政治', keywords: '國旗,政治,台灣' },
  { q: 'Taiwan election voting', category: '政治', keywords: '選舉,投票' },
  { q: 'Taiwan semiconductor factory', category: '科技', keywords: '半導體,科技,晶片' },
  { q: 'Taiwan technology park', category: '科技', keywords: '科學園區,科技' },
  { q: 'computer server data center', category: '科技', keywords: '伺服器,科技,網路' },
  { q: 'artificial intelligence robot', category: '科技', keywords: 'AI,科技' },
  { q: 'stock market trading floor', category: '財經', keywords: '股市,財經' },
  { q: 'Taiwan bank finance', category: '財經', keywords: '銀行,財經' },
  { q: 'container ship cargo port', category: '財經', keywords: '貨櫃,貿易,港口' },
  { q: 'Taiwan factory manufacturing', category: '財經', keywords: '工廠,製造' },
  { q: 'Taiwan hospital medical', category: '社會', keywords: '醫院,醫療' },
  { q: 'Taiwan school education', category: '社會', keywords: '學校,教育' },
  { q: 'Taiwan police public safety', category: '社會', keywords: '警察,治安' },
  { q: 'Taiwan firefighters emergency', category: '社會', keywords: '消防,救災' },
  { q: 'Taiwan baseball stadium', category: '體育', keywords: '棒球,體育' },
  { q: 'Taiwan basketball game', category: '體育', keywords: '籃球,體育' },
  { q: 'Taiwan marathon sports', category: '體育', keywords: '馬拉松,體育' },
  { q: 'Taiwan concert stage', category: '娛樂', keywords: '演唱會,娛樂' },
  { q: 'Taiwan film cinema', category: '娛樂', keywords: '電影,娛樂' },
  { q: 'United Nations building', category: '國際', keywords: '聯合國,國際' },
  { q: 'climate change conference', category: '國際', keywords: '氣候,國際' },
  { q: 'South China Sea ships', category: '國際', keywords: '海域,國際' },
  { q: 'Taiwan coast guard sea', category: '國際', keywords: '海巡,海域' },
  { q: 'Taiwan indigenous culture', category: '社會', keywords: '原住民,文化' },
  { q: 'Taiwan temple festival', category: '社會', keywords: '廟會,文化' },
  { q: 'Taiwan mountain landscape', category: '社會', keywords: '山景,台灣' },
  { q: 'Taiwan coastline beach', category: '社會', keywords: '海岸,台灣' },
  { q: 'renewable energy solar wind', category: '科技', keywords: '綠能,能源' },
  { q: 'electric vehicle charging', category: '科技', keywords: '電動車,能源' },
  { q: 'cybersecurity network', category: '科技', keywords: '資安,網路' },
  { q: 'public health vaccine clinic', category: '社會', keywords: '公衛,疫苗' },
  { q: 'agriculture farm harvest', category: '財經', keywords: '農業,收成' },
  { q: 'Taiwan tourism travel', category: '娛樂', keywords: '觀光,旅遊' },
  { q: 'court justice law building', category: '政治', keywords: '法院,司法' },
];

const TITLE_QUERY_HINTS: Array<{ re: RegExp; q: string; keywords: string }> = [
  { re: /颱風|豪雨|風雨|氣象|天氣/, q: 'Taiwan typhoon rain storm', keywords: '颱風,氣象' },
  { re: /地震|餘震/, q: 'Taiwan earthquake', keywords: '地震' },
  { re: /水災|淹水|洪水/, q: 'Taiwan flood', keywords: '水災' },
  { re: /外交|大使|國際組織|聯合國/, q: 'diplomacy international meeting', keywords: '外交,國際' },
  { re: /海域|海巡|南海/, q: 'coast guard sea patrol', keywords: '海域' },
  { re: /立法院|總統|選舉|投票/, q: 'Taiwan parliament politics', keywords: '政治' },
  { re: /股市|財經|銀行|經貿/, q: 'finance stock market', keywords: '財經' },
  { re: /半導體|晶片|科技|AI/, q: 'semiconductor technology', keywords: '科技' },
  { re: /高鐵|捷運|機場|交通/, q: 'Taiwan transit railway', keywords: '交通' },
  { re: /醫院|疫情|疫苗|醫療/, q: 'hospital medical public health', keywords: '醫療' },
  { re: /棒球|籃球|奧運|體育/, q: 'sports stadium Taiwan', keywords: '體育' },
  { re: /氣候|碳|能源/, q: 'climate energy renewable', keywords: '氣候,能源' },
  { re: /救災|消防|復原/, q: 'emergency rescue disaster', keywords: '救災' },
];

function simpleHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (`00000000${(h >>> 0).toString(16)}`).slice(-8) + input.length.toString(16);
}

function stripTracking(url: string): string {
  try {
    const u = new URL(url);
    u.searchParams.delete('utm_source');
    u.searchParams.delete('utm_campaign');
    u.searchParams.delete('utm_content');
    return u.toString();
  } catch {
    return url;
  }
}

function normalizeLicense(raw: string): string | null {
  const s = raw.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.includes('public domain') || s === 'pd' || s === 'pdm' || s.includes('cc0')) return 'cc0';
  if (/(cc[_ -]?by[_ -]?sa|by-sa)/.test(s)) return 'cc-by-sa';
  if (/(cc[_ -]?by\b|attribution)/.test(s) && !s.includes('nc') && !s.includes('nd')) return 'cc-by';
  if (s.includes('ogdl') || s.includes('government')) return 'government';
  // Reject NC/ND and unknown restrictive licenses.
  if (s.includes('nc') || s.includes('nd') || s.includes('copyright')) return null;
  return null;
}

export function queriesForArticle(title: string, category: string): string[] {
  const out: string[] = [];
  for (const hint of TITLE_QUERY_HINTS) {
    if (hint.re.test(title)) out.push(hint.q);
  }
  const cat = (category || '社會').trim();
  const byCat = COVER_SEED_QUERIES.filter((x) => x.category === cat).map((x) => x.q);
  out.push(...byCat.slice(0, 4));
  if (!out.length) out.push('Taiwan cityscape', 'Taiwan public life');
  return [...new Set(out)].slice(0, 6);
}

async function fetchWikimedia(query: string, category: string, keywords: string, limit = 40): Promise<CandidateImage[]> {
  const url =
    'https://commons.wikimedia.org/w/api.php?' +
    new URLSearchParams({
      action: 'query',
      generator: 'search',
      gsrsearch: query,
      gsrnamespace: '6',
      gsrlimit: String(Math.min(limit, 50)),
      prop: 'imageinfo',
      iiprop: 'url|size|mime|extmetadata',
      iiurlwidth: '1280',
      format: 'json',
      origin: '*',
    }).toString();
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    query?: { pages?: Record<string, {
      title?: string;
      imageinfo?: Array<{
        url?: string;
        thumburl?: string;
        mime?: string;
        width?: number;
        height?: number;
        extmetadata?: Record<string, { value?: string }>;
      }>;
    }> };
  };
  const pages = Object.values(data.query?.pages || {});
  const out: CandidateImage[] = [];
  for (const page of pages) {
    const info = page.imageinfo?.[0];
    if (!info) continue;
    const mime = (info.mime || '').toLowerCase();
    if (!mime.startsWith('image/') || mime.includes('svg')) continue;
    const licenseRaw = info.extmetadata?.LicenseShortName?.value || info.extmetadata?.License?.value || '';
    const license = normalizeLicense(licenseRaw);
    if (!license) continue;
    const sourceUrl = stripTracking(info.thumburl || info.url || '');
    if (!sourceUrl) continue;
    const artist = (info.extmetadata?.Artist?.value || '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 160);
    out.push({
      provider: 'wikimedia',
      sourceUrl,
      landingUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title || '')}`,
      title: (page.title || '').replace(/^File:/, ''),
      license,
      attribution: artist || 'Wikimedia Commons',
      categoryHint: category,
      keywords: `${keywords},${query}`.slice(0, 240),
      width: info.width,
      height: info.height,
      mime,
    });
  }
  return out;
}

async function fetchOpenverse(query: string, category: string, keywords: string, pageSize = 40): Promise<CandidateImage[]> {
  const url =
    'https://api.openverse.org/v1/images/?' +
    new URLSearchParams({
      q: query,
      // Commercial-safe: CC0 / public domain / CC BY / CC BY-SA
      license: 'cc0,pdm,by,by-sa',
      page_size: String(Math.min(pageSize, 50)),
      mature: 'false',
    }).toString();
  const res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    results?: Array<{
      title?: string;
      url?: string;
      foreign_landing_url?: string;
      license?: string;
      license_version?: string;
      creator?: string;
      attribution?: string;
      width?: number;
      height?: number;
    }>;
  };
  const out: CandidateImage[] = [];
  for (const row of data.results || []) {
    const license = normalizeLicense(`${row.license || ''} ${row.license_version || ''}`);
    if (!license || !row.url) continue;
    out.push({
      provider: 'openverse',
      sourceUrl: stripTracking(row.url),
      landingUrl: row.foreign_landing_url || row.url,
      title: row.title || query,
      license,
      attribution: (row.attribution || row.creator || 'Openverse').slice(0, 240),
      categoryHint: category,
      keywords: `${keywords},${query}`.slice(0, 240),
      width: row.width,
      height: row.height,
      mime: 'image/jpeg',
    });
  }
  return out;
}

async function storeCandidate(env: Env, candidate: CandidateImage): Promise<boolean> {
  if (!env.MEDIA) return false;
  const hash = simpleHash(candidate.sourceUrl);
  const existing = await env.DB.prepare('SELECT id FROM cover_stock WHERE source_url_hash = ?')
    .bind(hash)
    .first();
  if (existing) return false;

  let bytes: ArrayBuffer;
  let ctype = candidate.mime || 'image/jpeg';
  try {
    const fetched = await fetch(candidate.sourceUrl, {
      headers: { 'user-agent': UA },
      redirect: 'follow',
    });
    if (!fetched.ok) return false;
    ctype = fetched.headers.get('content-type') || ctype;
    if (!ctype.startsWith('image/') || ctype.includes('svg')) return false;
    bytes = await fetched.arrayBuffer();
    if (bytes.byteLength < 8_000 || bytes.byteLength > 8_000_000) return false;
  } catch {
    return false;
  }

  const id = newId('cov');
  const key = `stock/${candidate.provider}/${id}`;
  const contentHash = simpleHash(`${bytes.byteLength}:${hash}`);
  // Soft content dedupe: skip near-identical size+url hashes already stored.
  const dupContent = await env.DB.prepare(
    `SELECT id FROM cover_stock WHERE content_hash = ? LIMIT 1`,
  )
    .bind(contentHash)
    .first();
  if (dupContent) return false;

  await env.MEDIA.put(key, bytes, {
    httpMetadata: { contentType: ctype },
    customMetadata: {
      license: candidate.license,
      provider: candidate.provider,
      source: candidate.sourceUrl,
      attribution: candidate.attribution.slice(0, 200),
      storedAt: nowIso(),
    },
  });

  const ts = nowIso();
  try {
    await env.DB.prepare(
      `INSERT INTO cover_stock (
        id, provider, source_url, source_url_hash, landing_url, title, license, attribution,
        category_hint, keywords, width, height, r2_key, content_hash, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', ?, ?)`,
    )
      .bind(
        id,
        candidate.provider,
        candidate.sourceUrl,
        hash,
        candidate.landingUrl,
        candidate.title.slice(0, 240),
        candidate.license,
        candidate.attribution,
        candidate.categoryHint,
        candidate.keywords,
        candidate.width ?? null,
        candidate.height ?? null,
        key,
        contentHash,
        ts,
        ts,
      )
      .run();
  } catch {
    return false;
  }
  return true;
}

export async function seedCoverStock(
  env: Env,
  opts?: { maxStore?: number; queries?: typeof COVER_SEED_QUERIES },
): Promise<{ fetched: number; stored: number; skipped: number; queries: number }> {
  const maxStore = Math.max(10, Math.min(opts?.maxStore ?? 80, 200));
  const catalog = opts?.queries || COVER_SEED_QUERIES;
  // Rotate through catalog so repeated seeds fill different topics.
  const offset = Number(await getSetting(env, 'cover_stock_seed_offset', '0')) || 0;
  const batch = [...catalog.slice(offset % catalog.length), ...catalog.slice(0, offset % catalog.length)].slice(
    0,
    12,
  );
  await setSetting(env, 'cover_stock_seed_offset', String(offset + batch.length));

  let fetched = 0;
  let stored = 0;
  let skipped = 0;

  for (const item of batch) {
    if (stored >= maxStore) break;
    const perQuery = Math.ceil((maxStore - stored) / Math.max(1, batch.length - batch.indexOf(item)));
    const [wiki, openverse] = await Promise.all([
      fetchWikimedia(item.q, item.category, item.keywords, Math.min(40, perQuery + 10)),
      fetchOpenverse(item.q, item.category, item.keywords, Math.min(40, perQuery + 10)),
    ]);
    const merged = [...wiki, ...openverse];
    fetched += merged.length;
    // Shuffle lightly for diversity.
    for (let i = merged.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [merged[i], merged[j]] = [merged[j], merged[i]];
    }
    for (const cand of merged) {
      if (stored >= maxStore) break;
      const ok = await storeCandidate(env, cand);
      if (ok) stored += 1;
      else skipped += 1;
    }
  }

  await writeJobRun(env, 'cover_stock_seed', 'ok', { fetched, stored, skipped, queries: batch.length });
  return { fetched, stored, skipped, queries: batch.length };
}

export async function coverStockStats(env: Env): Promise<Record<string, number | string>> {
  const rows = await env.DB.prepare(
    `SELECT status, COUNT(*) AS c FROM cover_stock GROUP BY status`,
  ).all<{ status: string; c: number }>();
  const byStatus: Record<string, number> = {};
  for (const r of rows.results || []) byStatus[r.status] = r.c;
  const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
  return { total, ...byStatus };
}

export async function claimCoverFromStock(
  env: Env,
  opts: { articleId: string; title: string; category: string },
): Promise<{ coverUrl: string; coverLicense: string; stockId: string; r2Key: string } | null> {
  const enabled = (await getSetting(env, 'cover_stock_enabled', 'true')) !== 'false';
  if (!enabled || !env.MEDIA) return null;

  const already = await env.DB.prepare(
    `SELECT stock_id FROM cover_stock_usage WHERE article_id = ?`,
  )
    .bind(opts.articleId)
    .first<{ stock_id: string }>();
  if (already?.stock_id) {
    const row = await env.DB.prepare(`SELECT * FROM cover_stock WHERE id = ?`)
      .bind(already.stock_id)
      .first<CoverStockRow>();
    if (row?.r2_key) {
      return {
        coverUrl: mediaPublicUrl(env, row.r2_key),
        coverLicense: row.license,
        stockId: row.id,
        r2Key: row.r2_key,
      };
    }
  }

  const category = (opts.category || '社會').trim() || '社會';
  const hints = TITLE_QUERY_HINTS.filter((h) => h.re.test(opts.title)).flatMap((h) =>
    h.keywords.split(','),
  );
  const keywordNeedles = [...new Set([category, ...hints].filter(Boolean))].slice(0, 6);

  let row: CoverStockRow | null = null;
  for (const needle of keywordNeedles) {
    row =
      (await env.DB.prepare(
        `SELECT * FROM cover_stock
         WHERE status = 'available' AND r2_key IS NOT NULL
           AND (category_hint = ? OR keywords LIKE ?)
         ORDER BY created_at ASC LIMIT 1`,
      )
        .bind(category, `%${needle}%`)
        .first<CoverStockRow>()) || null;
    if (row) break;
  }
  if (!row) {
    row =
      (await env.DB.prepare(
        `SELECT * FROM cover_stock
         WHERE status = 'available' AND r2_key IS NOT NULL
         ORDER BY created_at ASC LIMIT 1`,
      ).first<CoverStockRow>()) || null;
  }
  if (!row?.r2_key) return null;

  const ts = nowIso();
  const updated = await env.DB.prepare(
    `UPDATE cover_stock
     SET status = 'used', used_article_id = ?, used_at = ?, updated_at = ?
     WHERE id = ? AND status = 'available'`,
  )
    .bind(opts.articleId, ts, ts, row.id)
    .run();
  if (!updated.meta.changes) return null;

  try {
    await env.DB.prepare(
      `INSERT INTO cover_stock_usage (id, stock_id, article_id, created_at) VALUES (?, ?, ?, ?)`,
    )
      .bind(newId('csu'), row.id, opts.articleId, ts)
      .run();
  } catch {
    // Unique conflict: another claim won; release if needed.
    return null;
  }

  return {
    coverUrl: mediaPublicUrl(env, row.r2_key),
    coverLicense: row.license,
    stockId: row.id,
    r2Key: row.r2_key,
  };
}

export async function maybeRefillCoverStock(env: Env): Promise<void> {
  const enabled = (await getSetting(env, 'cover_stock_enabled', 'true')) !== 'false';
  if (!enabled) return;
  const minAvailable = Number(await getSetting(env, 'cover_stock_min_available', '120')) || 120;
  const batch = Number(await getSetting(env, 'cover_stock_seed_batch', '60')) || 60;
  const avail = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM cover_stock WHERE status = 'available'`,
  ).first<{ c: number }>();
  if ((avail?.c || 0) >= minAvailable) return;
  await seedCoverStock(env, { maxStore: batch });
}

function mediaPublicUrl(env: Env, key: string): string {
  const base = (env.SITE_PUBLIC_URL || 'https://taiwannc.com').replace(/\/$/, '');
  return `${base}/v1/public/media/${encodeURIComponent(key)}`;
}
