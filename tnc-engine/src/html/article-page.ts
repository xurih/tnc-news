import type { Env, PublicArticle } from '../env';

function esc(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function linkifyEscaped(text: string): string {
  // text is already HTML-escaped; turn bare http(s) URLs into clickable links.
  return text.replace(
    /https?:\/\/[^\s<>"'）)\]]+/g,
    (url) => {
      const href = url.replace(/&amp;/g, '&');
      return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${url}</a>`;
    },
  );
}

function toParagraphHtml(content: string): string {
  const parts = content
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return '<p></p>';
  return parts
    .map((p) => `<p>${linkifyEscaped(esc(p)).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

export function renderArticleHtml(env: Env, article: PublicArticle): string {
  const site = (env.SITE_PUBLIC_URL || 'https://taiwannc.com').replace(/\/$/, '');
  const brand = env.BRAND_NAME || 'TNC 台灣網路觀察新聞網';
  const title = `${article.seoTitle}｜TNC NEWS`;
  const description = article.seoDescription || article.excerpt || article.title;
  const image = article.ogImage || `${site}/image/weblogo.png`;
  const published = article.date;
  const modified = article.updatedAt || published;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: article.title,
    description,
    image: image ? [image] : undefined,
    datePublished: published,
    dateModified: modified,
    author: {
      '@type': 'Person',
      name: article.author || 'TNC 編輯',
    },
    publisher: {
      '@type': 'Organization',
      name: brand,
      logo: {
        '@type': 'ImageObject',
        url: `${site}/image/weblogo.png`,
      },
    },
    mainEntityOfPage: article.url,
    articleSection: article.category,
    keywords: article.tags.join(', '),
  };

  return `<!DOCTYPE html>
<html lang="zh-TW">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<link rel="canonical" href="${esc(article.url)}" />
<meta property="og:type" content="article" />
<meta property="og:site_name" content="${esc(brand)}" />
<meta property="og:title" content="${esc(article.title)}" />
<meta property="og:description" content="${esc(description)}" />
<meta property="og:url" content="${esc(article.url)}" />
<meta property="og:image" content="${esc(image)}" />
<meta property="article:published_time" content="${esc(published)}" />
<meta property="article:modified_time" content="${esc(modified)}" />
<meta property="article:section" content="${esc(article.category)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${esc(article.title)}" />
<meta name="twitter:description" content="${esc(description)}" />
<meta name="twitter:image" content="${esc(image)}" />
<link rel="icon" href="${esc(site)}/image/weblogo.png" type="image/png" />
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;500;700;900&family=Inter:wght@400;600&display=swap" rel="stylesheet" />
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: 'Noto Sans TC', Inter, sans-serif; background: #0d0d0d; color: #f0f0f0; }
  .wrap { max-width: 820px; margin: 0 auto; padding: 28px 20px 64px; }
  .brand { display: inline-flex; align-items: center; gap: 10px; color: #aaa; text-decoration: none; margin-bottom: 28px; }
  .brand img { width: 36px; height: 36px; border-radius: 8px; }
  .cat { display: inline-flex; padding: 4px 14px; border-radius: 999px; border: 1px solid #2a2a2a; color: #ccc; font-size: 0.8rem; margin-bottom: 16px; }
  h1 { font-size: clamp(1.6rem, 3vw, 2.1rem); line-height: 1.3; margin: 0 0 12px; }
  .excerpt { color: #999; font-size: 1.05rem; line-height: 1.7; font-style: italic; padding-bottom: 18px; border-bottom: 1px solid #222; margin-bottom: 18px; }
  .meta { display: flex; flex-wrap: wrap; gap: 14px; color: #666; font-size: 0.82rem; margin-bottom: 22px; }
  .meta a { color: #aaa; text-decoration: underline; text-underline-offset: 2px; }
  .meta a:hover { color: #fff; }
  .cover { width: 100%; border-radius: 12px; overflow: hidden; margin-bottom: 24px; }
  .cover img { width: 100%; display: block; max-height: 480px; object-fit: cover; filter: grayscale(1); }
  .body { font-size: 1.02rem; line-height: 1.9; color: #ddd; }
  .body p { margin: 0 0 18px; }
  .body a { color: #d0d0d0; text-decoration: underline; text-underline-offset: 3px; word-break: break-all; }
  .body a:hover { color: #fff; }
  .share { margin-top: 32px; padding-top: 20px; border-top: 1px solid #222; display: flex; gap: 10px; flex-wrap: wrap; }
  .share a { color: #bbb; text-decoration: none; border: 1px solid #333; border-radius: 8px; padding: 8px 12px; font-size: 0.85rem; }
</style>
</head>
<body>
  <main class="wrap">
    <a class="brand" href="${esc(site)}/">
      <img src="${esc(site)}/image/weblogo.png" alt="TNC NEWS" />
      <span>${esc(brand)}</span>
    </a>
    <div class="cat">${esc(article.category)}</div>
    <h1>${esc(article.title)}</h1>
    ${article.excerpt ? `<p class="excerpt">${esc(article.excerpt)}</p>` : ''}
    <div class="meta">
      <span>${esc(article.author || 'TNC 編輯')}</span>
      <span>${esc(published)}</span>
      ${
        article.sourceName
          ? article.sourceUrl
            ? `<span>來源：<a href="${esc(article.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(article.sourceName)}</a></span>`
            : `<span>來源：${esc(article.sourceName)}</span>`
          : ''
      }
    </div>
    ${
      article.image
        ? `<div class="cover"><img src="${esc(article.image)}" alt="${esc(article.title)}" /></div>`
        : ''
    }
    <article class="body">${toParagraphHtml(article.content || '')}</article>
    <div class="share">
      <a href="https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(article.url)}" target="_blank" rel="noopener">分享 Facebook</a>
      <a href="https://line.me/R/msg/text/?${encodeURIComponent(article.title + '\n' + article.url)}" target="_blank" rel="noopener">分享 LINE</a>
      <a href="${esc(site)}/">回首頁</a>
    </div>
  </main>
</body>
</html>`;
}

export function renderNewsSitemap(articles: PublicArticle[]): string {
  const urls = articles
    .map(
      (a) => `  <url>
    <loc>${esc(a.url)}</loc>
    <news:news>
      <news:publication>
        <news:name>TNC NEWS</news:name>
        <news:language>zh-tw</news:language>
      </news:publication>
      <news:publication_date>${esc(a.date)}</news:publication_date>
      <news:title>${esc(a.title)}</news:title>
    </news:news>
    <lastmod>${esc(a.updatedAt)}</lastmod>
  </url>`,
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
${urls}
</urlset>`;
}
