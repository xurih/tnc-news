import { bumpMetric } from '../db/metrics';
import { getSetting, setSetting } from '../db/settings';
import { EngineError, type Env } from '../env';

export interface EditedStory {
  title: string;
  excerpt: string;
  content: string;
  category: string;
  tags: string[];
  riskLevel: 'normal' | 'high';
  needsReview: boolean;
  sourceAttribution: string;
}

interface SourceDraft {
  title: string;
  summary: string;
  url: string | null;
  sourceName: string;
  license: string | null;
  categoryHint: string | null;
}

const CATEGORIES = ['即時', '社會', '國際', '科技', '娛樂', '體育', '生活'] as const;

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

async function assertAiQuota(env: Env): Promise<void> {
  const day = await getSetting(env, 'ai_calls_day', '');
  const today = todayKey();
  if (day !== today) {
    await setSetting(env, 'ai_calls_day', today);
    await setSetting(env, 'ai_calls_today', '0');
  }
  const used = Number(await getSetting(env, 'ai_calls_today', '0')) || 0;
  const limit = Number(await getSetting(env, 'ai_daily_limit', '200')) || 200;
  if (used >= limit) {
    throw new EngineError(429, 'ai_quota', `AI daily limit reached (${limit}).`);
  }
}

async function bumpAiQuota(env: Env): Promise<void> {
  const today = todayKey();
  const day = await getSetting(env, 'ai_calls_day', '');
  if (day !== today) {
    await setSetting(env, 'ai_calls_day', today);
    await setSetting(env, 'ai_calls_today', '1');
    return;
  }
  const used = Number(await getSetting(env, 'ai_calls_today', '0')) || 0;
  await setSetting(env, 'ai_calls_today', String(used + 1));
}

function heuristicEdit(draft: SourceDraft): EditedStory {
  const category =
    CATEGORIES.find((c) => c === draft.categoryHint) ||
    (/地震|颱風|豪雨|警報|災害/.test(draft.title) ? '即時' : null) ||
    (/交通|公路|鐵道|航班/.test(draft.title) ? '生活' : null) ||
    (/證券|股市|上市|交易/.test(draft.title) ? '生活' : null) ||
    '社會';

  const title = draft.title.replace(/\s+/g, ' ').trim().slice(0, 70);
  const excerpt = (draft.summary || draft.title).replace(/\s+/g, ' ').trim().slice(0, 160);
  const attribution = `${draft.sourceName}${draft.license ? `（${draft.license}）` : ''}`;
  const body = [
    `${draft.sourceName}發布訊息指出，${excerpt}`,
    draft.url ? `詳細內容請參閱原始公告：${draft.url}` : '',
    `本報導依據公開資料整理，來源：${attribution}。TNC NEWS 未使用未授權圖片，亦未改寫超出原文可核實範圍的主觀推測。`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const riskLevel: 'normal' | 'high' = /死亡|爆炸|槍擊|性侵|綁架|重大傷亡/.test(title + excerpt)
    ? 'high'
    : 'normal';

  return {
    title,
    excerpt,
    content: body,
    category,
    tags: [draft.sourceName, category].filter(Boolean),
    riskLevel,
    needsReview: riskLevel === 'high',
    sourceAttribution: attribution,
  };
}

function extractJson(text: string): Partial<EditedStory> | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]) as Partial<EditedStory>;
  } catch {
    return null;
  }
}

export async function editStoryWithAi(env: Env, draft: SourceDraft): Promise<EditedStory> {
  await assertAiQuota(env);

  if (!env.AI) {
    const fallback = heuristicEdit(draft);
    await bumpMetric(env, 'ai_edited', 1);
    return fallback;
  }

  const prompt = `你是 TNC NEWS（台灣網路觀察新聞網）編輯。請把下列政府／授權公開資料改寫成繁體中文新聞草稿。
規則：
1. 正式新聞媒體語氣，避免「作為AI」「值得注意的是」「總而言之」等慣用語。
2. 不可捏造未出現在來源中的事實、數據、引言。
3. 不可抄襲其他商業媒體全文；只能根據提供來源改寫。
4. 不可建議或使用未授權照片。
5. 標題務實，不要聳動誇大。
6. category 只能是：即時、社會、國際、科技、娛樂、體育、生活。
7. 若涉及重大傷亡、治安敏感，needsReview=true 且 riskLevel=high。
只輸出 JSON：
{"title":"","excerpt":"","content":"","category":"","tags":[],"riskLevel":"normal|high","needsReview":false,"sourceAttribution":""}

來源名稱：${draft.sourceName}
授權：${draft.license || '未標示'}
來源網址：${draft.url || '無'}
原始標題：${draft.title}
原始摘要：${draft.summary || '無'}`;

  try {
    const result = (await env.AI.run('@cf/meta/llama-3.1-8b-instruct', {
      messages: [
        { role: 'system', content: 'You are a careful Taiwanese news desk editor. Output JSON only.' },
        { role: 'user', content: prompt },
      ],
      max_tokens: 900,
    })) as { response?: string };

    await bumpAiQuota(env);
    const parsed = extractJson(result.response || '');
    const fallback = heuristicEdit(draft);
    const edited: EditedStory = {
      title: (parsed?.title || fallback.title).trim().slice(0, 70),
      excerpt: (parsed?.excerpt || fallback.excerpt).trim().slice(0, 180),
      content: (parsed?.content || fallback.content).trim(),
      category: CATEGORIES.includes(parsed?.category as (typeof CATEGORIES)[number])
        ? (parsed?.category as string)
        : fallback.category,
      tags: Array.isArray(parsed?.tags) ? parsed!.tags!.map(String).slice(0, 8) : fallback.tags,
      riskLevel: parsed?.riskLevel === 'high' ? 'high' : fallback.riskLevel,
      needsReview: Boolean(parsed?.needsReview) || fallback.needsReview,
      sourceAttribution: (parsed?.sourceAttribution || fallback.sourceAttribution).trim(),
    };
    await bumpMetric(env, 'ai_edited', 1);
    return edited;
  } catch {
    await bumpAiQuota(env);
    const fallback = heuristicEdit(draft);
    await bumpMetric(env, 'ai_edited', 1);
    return fallback;
  }
}
