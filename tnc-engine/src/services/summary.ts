import type { ArticleRecord } from '../env';

/** Build a Threads-friendly short post with room for the article URL. */
export function buildThreadsCaption(article: ArticleRecord, articleUrl: string): string {
  const handle = '@twtnc';
  const url = articleUrl.trim();
  const budget = 500 - url.length - handle.length - 8; // newlines + spacing
  const raw = (article.excerpt || article.title || '').replace(/\s+/g, ' ').trim();
  let summary = raw.slice(0, Math.max(40, budget));
  if (raw.length > summary.length) {
    summary = `${summary.replace(/[，。,\s]+$/u, '')}…`;
  }
  const titleLine = article.title.trim().slice(0, 80);
  const body = `${titleLine}\n\n${summary}\n\n${url}\n${handle}`;
  return body.length <= 500 ? body : `${titleLine}\n\n${url}\n${handle}`.slice(0, 500);
}

/**
 * Facebook Page feed caption from existing article fields only (no AI).
 * Includes title, excerpt, source attribution, and the official article URL.
 */
export function buildFacebookCaption(article: ArticleRecord, articleUrl: string): string {
  const title = article.title.trim();
  const summary = (article.excerpt || '').replace(/\s+/g, ' ').trim();
  const source = (article.source_name || '').trim();
  const url = articleUrl.trim();

  const lines = [title];
  if (summary) lines.push('', summary);
  if (source) lines.push('', `消息來源：${source}`);
  if (url) lines.push('', url);
  lines.push('', '— TNC NEWS');
  return lines.join('\n').trim();
}
