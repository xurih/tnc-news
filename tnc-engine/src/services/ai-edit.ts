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
  editorMode: 'ai' | 'template';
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
    await setSetting(env, 'ai_cost_day', today);
    await setSetting(env, 'ai_cost_usd_today', '0');
  }
  const used = Number(await getSetting(env, 'ai_calls_today', '0')) || 0;
  const limit = Number(await getSetting(env, 'ai_daily_limit', '200')) || 200;
  if (used >= limit) {
    throw new EngineError(429, 'ai_quota', `AI daily call limit reached (${limit}).`);
  }

  const costDay = await getSetting(env, 'ai_cost_day', '');
  if (costDay !== today) {
    await setSetting(env, 'ai_cost_day', today);
    await setSetting(env, 'ai_cost_usd_today', '0');
  }
  const costUsed = Number(await getSetting(env, 'ai_cost_usd_today', '0')) || 0;
  const costLimit = Number(await getSetting(env, 'ai_daily_cost_limit_usd', '5')) || 5;
  if (costUsed >= costLimit) {
    throw new EngineError(429, 'ai_cost_quota', `AI daily cost limit reached ($${costLimit}).`);
  }
}

async function bumpAiSuccess(env: Env): Promise<void> {
  const today = todayKey();
  const day = await getSetting(env, 'ai_calls_day', '');
  if (day !== today) {
    await setSetting(env, 'ai_calls_day', today);
    await setSetting(env, 'ai_calls_today', '1');
  } else {
    const used = Number(await getSetting(env, 'ai_calls_today', '0')) || 0;
    await setSetting(env, 'ai_calls_today', String(used + 1));
  }

  const costDay = await getSetting(env, 'ai_cost_day', '');
  const perCall = Number(await getSetting(env, 'ai_cost_per_call_usd', '0.01')) || 0.01;
  if (costDay !== today) {
    await setSetting(env, 'ai_cost_day', today);
    await setSetting(env, 'ai_cost_usd_today', String(perCall));
  } else {
    const costUsed = Number(await getSetting(env, 'ai_cost_usd_today', '0')) || 0;
    await setSetting(env, 'ai_cost_usd_today', String(Number((costUsed + perCall).toFixed(4))));
  }
}

function heuristicEdit(draft: SourceDraft): EditedStory {
  const category =
    CATEGORIES.find((c) => c === draft.categoryHint) ||
    (/地震|颱風|豪雨|警報|災害/.test(draft.title) ? '即時' : null) ||
    (/交通|公路|鐵道|航班/.test(draft.title) ? '生活' : null) ||
    (/證券|股市|上市|交易/.test(draft.title) ? '生活' : null) ||
    (/科技|AI|半導體|資安/.test(draft.title) ? '科技' : null) ||
    (/棒球|籃球|奧運|世錦|中華隊/.test(draft.title) ? '體育' : null) ||
    (/電影|影集|演唱會|娛樂/.test(draft.title) ? '娛樂' : null) ||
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
    editorMode: 'template',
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
  // Template path when AI unavailable or over quota — never counted as AI success.
  if (!env.AI) {
    const fallback = heuristicEdit(draft);
    await bumpMetric(env, 'template_edited', 1);
    return fallback;
  }

  try {
    await assertAiQuota(env);
  } catch {
    const fallback = heuristicEdit(draft);
    await bumpMetric(env, 'template_edited', 1);
    await bumpMetric(env, 'ai_quota_blocked', 1);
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
    const rawText = await runWorkersAiText(env, prompt);
    const parsed = extractJson(rawText);
    if (!parsed?.title || !parsed?.content) {
      // AI responded but unusable → template fallback, not AI success.
      await bumpMetric(env, 'ai_failed', 1);
      await bumpMetric(env, 'template_edited', 1);
      return heuristicEdit(draft);
    }

    await bumpAiSuccess(env);
    const fallback = heuristicEdit(draft);
    const edited: EditedStory = {
      title: parsed.title.trim().slice(0, 70),
      excerpt: (parsed.excerpt || fallback.excerpt).trim().slice(0, 180),
      content: parsed.content.trim(),
      category: CATEGORIES.includes(parsed.category as (typeof CATEGORIES)[number])
        ? (parsed.category as string)
        : fallback.category,
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).slice(0, 8) : fallback.tags,
      riskLevel: parsed.riskLevel === 'high' ? 'high' : fallback.riskLevel,
      needsReview: Boolean(parsed.needsReview) || fallback.needsReview,
      sourceAttribution: (parsed.sourceAttribution || fallback.sourceAttribution).trim(),
      editorMode: 'ai',
    };
    await bumpMetric(env, 'ai_edited', 1);
    return edited;
  } catch {
    await bumpMetric(env, 'ai_failed', 1);
    await bumpMetric(env, 'template_edited', 1);
    return heuristicEdit(draft);
  }
}

function coerceAiText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  const obj = result as Record<string, unknown>;
  if (typeof obj.response === 'string') return obj.response;
  if (typeof obj.text === 'string') return obj.text;
  if (typeof obj.result === 'string') return obj.result;
  return '';
}

async function runWorkersAiText(env: Env, prompt: string): Promise<string> {
  if (!env.AI) throw new Error('AI binding missing');
  const input = {
    messages: [
      { role: 'system', content: 'You are a careful Taiwanese news desk editor. Output JSON only.' },
      { role: 'user', content: prompt },
    ],
    max_tokens: 900,
  };
  // Prefer small/fast catalog models; older 3.1/3.0 instruct IDs are deprecated.
  const models = [
    '@cf/meta/llama-3.2-3b-instruct',
    '@cf/meta/llama-3.2-1b-instruct',
    '@cf/meta/llama-4-scout-17b-16e-instruct',
  ];
  const errors: string[] = [];
  for (const model of models) {
    try {
      const result = await (env.AI as { run: (m: string, i: unknown) => Promise<unknown> }).run(
        model,
        input,
      );
      const text = coerceAiText(result);
      if (text.trim()) return text;
      errors.push(`${model}: empty response`);
    } catch (error) {
      errors.push(`${model}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(errors.join(' | '));
}

export async function smokeTestAi(env: Env): Promise<Record<string, unknown>> {
  if (!env.AI) return { ok: false, reason: 'ai_binding_missing' };
  try {
    const text = await runWorkersAiText(
      env,
      '只輸出 JSON：{"title":"測試標題","excerpt":"摘要","content":"內文一段","category":"社會","tags":["測試"],"riskLevel":"normal","needsReview":false,"sourceAttribution":"TNC"}',
    );
    const parsed = extractJson(text);
    return { ok: Boolean(parsed?.title), parsed, sample: text.slice(0, 300) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
