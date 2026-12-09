import type { Env } from '../env';
import { newId, nowIso } from '../http';
import { claimCoverFromStock, maybeRefillCoverStock, seedCoverStock } from './cover-stock';

export interface CoverDecision {
  coverUrl: string;
  coverLicense: string;
  storedKey: string | null;
  usedBrandedCard: boolean;
  fromStock?: boolean;
}

const LICENSED = new Set(['ogdl', 'cc0', 'cc-by', 'cc-by-4.0', 'cc-by-sa', 'government', 'tnc-owned']);

/** Decide whether a source image may be reused; else claim copyright-free stock; else branded SVG. */
export async function resolveCoverImage(
  env: Env,
  opts: {
    title: string;
    category: string;
    sourceImageUrl?: string | null;
    sourceImageLicense?: string | null;
    reusePolicy?: string | null;
    articleId: string;
  },
): Promise<CoverDecision> {
  const license = (opts.sourceImageLicense || '').trim().toLowerCase();
  const policy = (opts.reusePolicy || '').toLowerCase();

  const imageLicensed =
    Boolean(opts.sourceImageUrl) &&
    (LICENSED.has(license) || (policy === 'ogdl' && Boolean(opts.sourceImageUrl)));

  if (imageLicensed && opts.sourceImageUrl && env.MEDIA) {
    try {
      const fetched = await fetch(opts.sourceImageUrl, {
        headers: { 'user-agent': 'TNC-NewsBot/1.0 (+https://taiwannc.com)' },
      });
      if (fetched.ok) {
        const ctype = fetched.headers.get('content-type') || 'image/jpeg';
        if (ctype.startsWith('image/') && !ctype.includes('svg')) {
          const key = `covers/${opts.articleId}/${newId('img')}`;
          await env.MEDIA.put(key, await fetched.arrayBuffer(), {
            httpMetadata: { contentType: ctype },
            customMetadata: {
              license: license || 'ogdl',
              source: opts.sourceImageUrl,
              storedAt: nowIso(),
            },
          });
          const publicUrl = mediaPublicUrl(env, key);
          return {
            coverUrl: publicUrl,
            coverLicense: license || 'ogdl',
            storedKey: key,
            usedBrandedCard: false,
          };
        }
      }
    } catch {
      // fall through to stock / branded card
    }
  }

  // Prefer unused copyright-free stock matched to title/category.
  const stock = await claimCoverFromStock(env, {
    articleId: opts.articleId,
    title: opts.title,
    category: opts.category,
  });
  if (stock) {
    // Opportunistic refill so pool stays large.
    void maybeRefillCoverStock(env).catch(() => undefined);
    return {
      coverUrl: stock.coverUrl,
      coverLicense: stock.coverLicense,
      storedKey: stock.r2Key,
      usedBrandedCard: false,
      fromStock: true,
    };
  }

  // Pool empty / miss → quick targeted seed then retry once.
  try {
    await seedCoverStock(env, { maxStore: 24 });
    const retry = await claimCoverFromStock(env, {
      articleId: opts.articleId,
      title: opts.title,
      category: opts.category,
    });
    if (retry) {
      return {
        coverUrl: retry.coverUrl,
        coverLicense: retry.coverLicense,
        storedKey: retry.r2Key,
        usedBrandedCard: false,
        fromStock: true,
      };
    }
  } catch {
    // fall through
  }

  // Last resort: B&W TNC branded card.
  const svg = brandedCardSvg(opts.title, opts.category);
  const key = `cards/${opts.articleId}.svg`;
  if (env.MEDIA) {
    await env.MEDIA.put(key, svg, {
      httpMetadata: { contentType: 'image/svg+xml; charset=utf-8' },
      customMetadata: { license: 'tnc-owned', storedAt: nowIso() },
    });
    return {
      coverUrl: mediaPublicUrl(env, key),
      coverLicense: 'tnc-owned',
      storedKey: key,
      usedBrandedCard: true,
    };
  }

  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  return {
    coverUrl: dataUri,
    coverLicense: 'tnc-owned',
    storedKey: null,
    usedBrandedCard: true,
  };
}

function mediaPublicUrl(env: Env, key: string): string {
  const base = (env.SITE_PUBLIC_URL || 'https://taiwannc.com').replace(/\/$/, '');
  return `${base}/v1/public/media/${encodeURIComponent(key)}`;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function brandedCardSvg(title: string, category: string): string {
  const safeTitle = escapeXml(title.slice(0, 48));
  const safeCat = escapeXml(category || '新聞');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#111111"/>
      <stop offset="55%" stop-color="#1a1a1a"/>
      <stop offset="100%" stop-color="#2a2a2a"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#g)"/>
  <rect x="48" y="48" width="1104" height="534" fill="none" stroke="#b0b0b0" stroke-width="2" opacity="0.75"/>
  <text x="72" y="120" fill="#e8e8e8" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="28" letter-spacing="3">TNC NEWS</text>
  <text x="72" y="160" fill="#9a9a9a" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="20">${safeCat}</text>
  <foreignObject x="72" y="220" width="1050" height="280">
    <div xmlns="http://www.w3.org/1999/xhtml" style="color:#f2f2f2;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:44px;line-height:1.35;font-weight:600;">
      ${safeTitle}
    </div>
  </foreignObject>
  <text x="72" y="545" fill="#9a9a9a" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="18">台灣網路觀察新聞網 · taiwannc.com</text>
</svg>`;
}
