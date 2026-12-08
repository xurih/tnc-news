import { estimateTokensFromText } from '../pricing';
import type { AiCompletionRequest, AiCompletionResult, AiCompletionUsage } from '../types';
import { AiProviderCallError } from '../types';

function usageFromPayload(
  payload: unknown,
  fallbackPrompt: number,
  fallbackCompletion: number,
): AiCompletionUsage {
  const usage = (payload as { usageMetadata?: Record<string, number> } | null)?.usageMetadata;
  const promptTokens = Number(usage?.promptTokenCount || 0) || fallbackPrompt;
  const completionTokens = Number(usage?.candidatesTokenCount || 0) || fallbackCompletion;
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    neurons: 0,
    costUsd: 0,
    freeTier: true,
  };
}

export async function runGeminiCompletion(opts: {
  apiKey: string;
  model: string;
  req: AiCompletionRequest;
}): Promise<AiCompletionResult> {
  const model = opts.model || 'gemini-2.0-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(opts.apiKey)}`;
  const promptFallback = estimateTokensFromText(opts.req.messages.map((m) => m.content).join('\n'));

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
    throw new AiProviderCallError(`gemini non-JSON HTTP ${res.status}`, {
      provider: 'gemini',
      model,
      usage: usageFromPayload(null, promptFallback, 0),
    });
  }

  if (!res.ok) {
    const err =
      (payload as { error?: { message?: string } } | null)?.error?.message ||
      rawText.slice(0, 300);
    const usage = usageFromPayload(payload, promptFallback, 0);
    throw new AiProviderCallError(`gemini API error: ${err}`, {
      provider: 'gemini',
      model,
      usage: usage.totalTokens > 0 ? usage : undefined,
    });
  }

  const text =
    (payload as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> })
      ?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('')
      .trim() || '';
  const usage = usageFromPayload(
    payload,
    promptFallback,
    text ? estimateTokensFromText(text) : 0,
  );

  if (!text) {
    throw new AiProviderCallError('gemini empty completion', {
      provider: 'gemini',
      model,
      usage,
    });
  }

  return {
    text,
    provider: 'gemini',
    model,
    usage,
    raw: payload,
  };
}
