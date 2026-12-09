import { bumpMetric } from '../db/metrics';
import { getSetting } from '../db/settings';
import type { Env } from '../env';
import { gatewayComplete } from './ai-gateway';
import { AiQuotaPausedError } from './ai-gateway/types';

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
  provider?: string;
  model?: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    neurons: number;
    costUsd: number;
  };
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

export { AiQuotaPausedError };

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

/** Detect mid-sentence cutoffs from truncated model output. */
export function looksTruncated(text: string): boolean {
  const raw = String(text || '').trim();
  // Ignore boilerplate that often follows a cut-off narrative.
  const t = raw
    .split(/\n*詳細內容請參閱/)[0]
    .split(/\n*本報導依據公開資料/)[0]
    .trim();
  if (t.length < 50) return true;
  if (/[，、：:；;及與並而的了在為把被將於和]$/.test(t)) return true;
  if (!/[。！？!?]/.test(t)) return true;
  // Has punctuation overall but last sentence incomplete.
  if (!/[。！？!?」』]$/.test(t) && t.length > 80) return true;
  return false;
}

function buildPrompt(draft: SourceDraft): string {
  return `你是 TNC NEWS（台灣網路觀察新聞網）編輯。請把下列政府／授權公開資料改寫成繁體中文新聞草稿。
規則：
1. 正式新聞媒體語氣，避免「作為AI」「值得注意的是」「總而言之」等慣用語。
2. 不可捏造未出現在來源中的事實、數據、引言。
3. 不可抄襲其他商業媒體全文；只能根據提供來源改寫。
4. 不可建議或使用未授權照片。
5. 標題務實，不要聳動誇大。
6. category 只能是：即時、社會、國際、科技、娛樂、體育、生活。一般政府／縣市／部會公告歸「社會」或「國際」（外交／海外），「即時」僅用於突發災防警報。
7. 若涉及重大傷亡、治安敏感，needsReview=true 且 riskLevel=high。
8. content 必須寫完整，至少兩段完整句子，每段以句號結尾；禁止在「，／並／與／的」等處中途截斷。
9. 若來源資料不足，仍須輸出完整可讀短稿，並清楚說明細節請見原始公告連結，不可留下半句。
只輸出 JSON：
{"title":"","excerpt":"","content":"","category":"","tags":[],"riskLevel":"normal|high","needsReview":false,"sourceAttribution":""}

來源名稱：${draft.sourceName}
授權：${draft.license || '未標示'}
來源網址：${draft.url || '無'}
原始標題：${draft.title}
原始摘要：${draft.summary || '無'}`;
}

/**
 * AI edit via multi-provider gateway.
 * On free-quota pause: throws AiQuotaPausedError so pipeline keeps the queue (no paid spend).
 * On provider failure: optional template only when pause_on_quota is not forcing hold.
 */
async function expandDraftFromUrl(draft: SourceDraft): Promise<SourceDraft> {
  if (!draft.url || (draft.summary || '').trim().length >= 500) return draft;
  try {
    const res = await fetch(draft.url, {
      headers: {
        'user-agent': 'TNC-NewsBot/1.0 (+https://taiwannc.com; news desk)',
        accept: 'text/html,application/xhtml+xml',
      },
      redirect: 'follow',
    });
    if (!res.ok) return draft;
    const html = await res.text();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 2800);
    if (text.length > (draft.summary || '').length + 80) {
      return { ...draft, summary: text };
    }
  } catch {
    // keep original summary
  }
  return draft;
}

export async function editStoryWithAi(env: Env, draft: SourceDraft): Promise<EditedStory> {
  const pauseOnQuota = (await getSetting(env, 'ai_pause_on_quota', 'true')) !== 'false';
  const enriched = await expandDraftFromUrl(draft);

  const fallback = heuristicEdit(enriched);
  const runOnce = async (maxTokens: number) =>
    gatewayComplete(env, {
      messages: [
        {
          role: 'system',
          content:
            'You are a careful Taiwanese news desk editor. Output JSON only in Traditional Chinese. Never truncate content mid-sentence.',
        },
        { role: 'user', content: buildPrompt(enriched) },
      ],
      maxTokens,
      temperature: 0.2,
    });

  try {
    let result = await runOnce(1800);
    let parsed = extractJson(result.text);
    if (parsed?.content && looksTruncated(parsed.content)) {
      // One retry with a higher budget before falling back to template.
      result = await runOnce(2400);
      parsed = extractJson(result.text);
    }

    if (!parsed?.title || !parsed?.content || looksTruncated(parsed.content)) {
      await bumpMetric(env, 'ai_failed', 1);
      await bumpMetric(env, 'template_edited', 1);
      return fallback;
    }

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
      provider: result.provider,
      model: result.model,
      usage: {
        promptTokens: result.usage.promptTokens,
        completionTokens: result.usage.completionTokens,
        neurons: result.usage.neurons,
        costUsd: result.usage.costUsd,
      },
    };
    await bumpMetric(env, 'ai_edited', 1);
    return edited;
  } catch (error) {
    if (error instanceof AiQuotaPausedError) {
      await bumpMetric(env, 'ai_quota_paused', 1);
      if (pauseOnQuota) throw error;
      await bumpMetric(env, 'template_edited', 1);
      return heuristicEdit(draft);
    }
    await bumpMetric(env, 'ai_failed', 1);
    await bumpMetric(env, 'template_edited', 1);
    return heuristicEdit(draft);
  }
}

export async function smokeTestAi(env: Env): Promise<Record<string, unknown>> {
  try {
    const result = await gatewayComplete(env, {
      messages: [
        { role: 'system', content: 'Output JSON only.' },
        {
          role: 'user',
          content:
            '只輸出 JSON：{"title":"測試標題","excerpt":"摘要","content":"內文一段","category":"社會","tags":["測試"],"riskLevel":"normal","needsReview":false,"sourceAttribution":"TNC"}',
        },
      ],
      maxTokens: 400,
    });
    const parsed = extractJson(result.text);
    return {
      ok: Boolean(parsed?.title),
      provider: result.provider,
      model: result.model,
      usage: result.usage,
      parsed,
      sample: result.text.slice(0, 400),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      code: error instanceof AiQuotaPausedError ? error.code : undefined,
    };
  }
}

/** Probe each ready independent free provider (never Workers AI). */
export async function verifyProviders(env: Env): Promise<Record<string, unknown>> {
  const { getAiGatewayStatus, updateAiGatewaySettings, gatewayComplete } = await import(
    './ai-gateway'
  );
  const gateway = await getAiGatewayStatus(env);
  const targets = (gateway.providers || []).filter(
    (p) => p.id !== 'workers_ai' && p.secretConfigured,
  );
  const results: Array<Record<string, unknown>> = [];
  const prevPrimary = gateway.primaryProvider;
  const prevModel = gateway.primaryModel;

  for (const p of targets) {
    // Prefer first free-capable model advertised for this provider.
    const model =
      p.id === 'gemini'
        ? 'gemini-3.5-flash-lite'
        : p.id === 'openrouter'
          ? 'recursive/flint-v1.1:free'
          : p.id === 'groq'
            ? 'openai/gpt-oss-120b'
            : p.models[0] || '';
    try {
      if (!p.enabled || !p.termsOk || !p.freeAccountOk || !p.forbidPaidRoutes) {
        results.push({
          provider: p.id,
          ok: false,
          skipped: true,
          reason: 'missing enabled/terms/free_account/forbid_paid_routes',
          usageToday: p.usageToday,
        });
        continue;
      }
      // Pin primary so gatewayComplete({ model }) only attempts this provider.
      await updateAiGatewaySettings(env, {
        ai_primary_provider: p.id,
        ai_primary_model: model,
      });
      const started = Date.now();
      const result = await gatewayComplete(env, {
        messages: [
          { role: 'system', content: 'Output JSON only.' },
          {
            role: 'user',
            content:
              '只輸出 JSON：{"title":"測試標題","excerpt":"摘要","content":"內文一段","category":"社會","tags":["測試"],"riskLevel":"normal","needsReview":false,"sourceAttribution":"TNC"}',
          },
        ],
        maxTokens: 400,
        model,
      });
      const parsed = extractJson(result.text);
      results.push({
        provider: result.provider,
        model: result.model,
        ok: Boolean(parsed?.title) && result.provider === p.id,
        latencyMs: Date.now() - started,
        usage: result.usage,
        parsed,
        usageToday: p.usageToday,
      });
    } catch (error) {
      results.push({
        provider: p.id,
        model,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  await updateAiGatewaySettings(env, {
    ai_primary_provider: prevPrimary,
    ai_primary_model: prevModel,
  });

  const okCount = results.filter((r) => r.ok).length;
  return {
    ok: okCount > 0,
    workersAiForcedOff: true,
    freeOnly: gateway.freeOnlyMode,
    verified: okCount,
    total: targets.length,
    results,
  };
}

/** Dedicated Qwen Traditional Chinese news edit quality probe. */
export async function testQwenNewsEdit(env: Env): Promise<Record<string, unknown>> {
  const draft: SourceDraft = {
    title: '中央氣象署發布陸上強風特報 北部沿海慎防',
    summary:
      '中央氣象署表示，受東北季風影響，今日北部及東北部沿海空曠地區有強陣風，請民眾注意安全。此為公開氣象資訊摘要，供編輯品質測試使用。',
    url: 'https://www.cwa.gov.tw/',
    sourceName: '中央氣象署',
    license: '政府資料開放授權條款-第1版',
    categoryHint: '即時',
  };

  const models = ['@cf/qwen/qwen3-30b-a3b-fp8', '@cf/qwen/qwen3.8-27b'];
  const attempts: Array<Record<string, unknown>> = [];

  for (const model of models) {
    try {
      const result = await gatewayComplete(env, {
        messages: [
          {
            role: 'system',
            content:
              'You are a careful Taiwanese news desk editor. Output JSON only in Traditional Chinese.',
          },
          { role: 'user', content: buildPrompt(draft) },
        ],
        maxTokens: 900,
        model,
      });
      const parsed = extractJson(result.text);
      const traditionalHits = (result.text.match(/[\u4e00-\u9fff]/g) || []).length;
      const simplifiedOnly =
        /[后发门车网络]/u.test(result.text) && !/後|發|門|車|網路/.test(result.text);
      const report = {
        ok: Boolean(parsed?.title && parsed?.content),
        provider: result.provider,
        model: result.model,
        usage: result.usage,
        traditionalCharCount: traditionalHits,
        likelySimplifiedLeak: simplifiedOnly,
        parsed,
        sample: result.text.slice(0, 500),
      };
      attempts.push(report);
      if (report.ok) return { ...report, attempts };
    } catch (error) {
      attempts.push({
        ok: false,
        model,
        error: error instanceof Error ? error.message : String(error),
        code: error instanceof AiQuotaPausedError ? error.code : undefined,
      });
    }
  }

  return {
    ok: false,
    requestedPrimary: '@cf/qwen/qwen3-30b-a3b-fp8',
    note: 'qwen3-30b-a3b-fp8 may be deprecated on this account; see attempts for alternatives.',
    attempts,
  };
}
