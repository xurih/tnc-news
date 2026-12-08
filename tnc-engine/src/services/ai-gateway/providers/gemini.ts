import { estimateTokensFromText } from '../pricing';
import type { AiCompletionRequest, AiCompletionResult } from '../types';

export async function runGeminiCompletion(opts: {
  apiKey: string;
  model: string;
  req: AiCompletionRequest;
}): Promise<AiCompletionResult> {
  const model = opts.model || 'gemini-2.0-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(opts.apiKey)}`;

  const system = opts.req.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const contents = opts.req.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents,
      generationConfig: {
        maxOutputTokens: opts.req.maxTokens ?? 900,
        temperature: opts.req.temperature ?? 0.2,
      },
    }),
  });

  const rawText = await res.text();
  let payload: unknown = null;
  try {
    payload = rawText ? JSON.parse(rawText) : null;
  } catch {
    throw new Error(`gemini non-JSON HTTP ${res.status}`);
  }
  if (!res.ok) {
    const err =
      (payload as { error?: { message?: string } } | null)?.error?.message ||
      rawText.slice(0, 300);
    throw new Error(`gemini API error: ${err}`);
  }

  const text =
    (payload as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> })
      ?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('')
      .trim() || '';
  if (!text) throw new Error('gemini empty completion');

  const usage = (payload as { usageMetadata?: Record<string, number> })?.usageMetadata;
  const promptTokens =
    Number(usage?.promptTokenCount || 0) ||
    estimateTokensFromText(opts.req.messages.map((m) => m.content).join('\n'));
  const completionTokens =
    Number(usage?.candidatesTokenCount || 0) || estimateTokensFromText(text);

  return {
    text,
    provider: 'gemini',
    model,
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      neurons: 0,
      costUsd: 0,
      freeTier: true,
    },
    raw: payload,
  };
}
