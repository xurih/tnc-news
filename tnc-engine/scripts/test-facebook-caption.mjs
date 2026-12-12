#!/usr/bin/env node
/**
 * Local unit checks for Facebook caption formatting (no network, no secrets).
 * Mirrors buildFacebookCaption() contract in src/services/summary.ts.
 */
function buildFacebookCaption(article, articleUrl) {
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

const article = {
  title: '測試標題：台網觀發布系統',
  excerpt: '這是摘要內容，用於驗證貼文格式。',
  source_name: '中央社',
};

const caption = buildFacebookCaption(article, 'https://taiwannc.com/news/demo-slug');

const checks = [
  ['includes title', caption.includes(article.title)],
  ['includes excerpt', caption.includes(article.excerpt)],
  ['includes source', caption.includes('消息來源：中央社')],
  ['includes url', caption.includes('https://taiwannc.com/news/demo-slug')],
  ['includes brand', caption.includes('TNC NEWS')],
  ['no token leakage pattern', !/access_token|EAAG|secret/i.test(caption)],
];

let failed = 0;
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
  if (!ok) failed += 1;
}

console.log('\n--- caption preview ---\n' + caption + '\n-----------------------');
process.exit(failed ? 1 : 0);
