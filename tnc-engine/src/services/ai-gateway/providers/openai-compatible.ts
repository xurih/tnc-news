import { estimateTokensFromText } from '../pricing';
import type { AiProviderId } from '../types';
import type { AiCompletionRequest, AiCompletionResult, AiCompletionUsage } from '../types';
import { AiProviderCallError } from '../types';

function usageFromPayload(
  payload: unknown,
  fallbackPrompt: number,
  fallbackCompletion: number,
): AiCompletionUsage {
  const usage = (payload as { usage?: Record<string, number> } | null)?.usage;
  const promptTokens = Number(usage?.prompt_tokens || 0) || fallbackPrompt;
  const completionTokens = Number(usage?.completion_tokens || 0) || fallbackCompletion;
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    neurons: 0,
    costUsd: 0,
    freeTier: true,
  };
}

/**
 * Shared OpenAI-compatible chat completions client for Groq / NVIDIA NIM / OpenRouter / Ollama.
 * Providers stay disabled until secrets + terms flags are set; this module only implements the HTTP shape.
 */
export async function runOpenAiCompatibleCompletion(opts: {
  provider: AiProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
  req: AiCompletionRequest;
  extraHeaders?: Record<string, string>;
  extraBody?: Record<string, unknown>;
}): Promise<AiCompletionResult> {
  const url = `${opts.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const promptFallback = estimateTokensFromText(opts.req.messages.map((m) => m.content).join('\n'));

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${opts.apiKey}`,
      'Content-Type': 'application/json',
      ...opts.extraHeaders,
    },
    body: JSON.stringify({
      model: opts.model,
      messages: opts.req.messages,
      max_tokens: opts.req.maxTokens ?? 900,
      temperature: opts.req.temperature ?? 0.2,
      ...opts.extraBody,
    }),
  });

  const rawText = await res.text();
  let payload: unknown = null;
  try {
    payload = rawText ? JSON.parse(rawText) : null;
  } catch {
    throw new AiProviderCallError(
      `${opts.provider} non-JSON HTTP ${res.status}: ${rawText.slice(0, 200)}`,
      {
        provider: opts.provider,
        model: opts.model,
        // Non-JSON error bodies rarely include usage; do not invent completion spend.
        usage: usageFromPayload(null, promptFallback, 0),
      },
    );
  }

  if (!res.ok) {
    const err =
      (payload as { error?: { message?: string } } | null)?.error?.message ||
      rawText.slice(0, 300) ||
      `HTTP ${res.status}`;
    const usage = usageFromPayload(payload, promptFallback, 0);
    throw new AiProviderCallError(`${opts.provider} API error: ${err}`, {
      provider: opts.provider,
      model: opts.model,
      usage: usage.totalTokens > 0 ? usage : undefined,
    });
  }

  const choice = (payload as { choices?: Array<{ message?: { content?: string } }> })?.choices?.[0];
  const text = choice?.message?.content?.trim() || '';
  const usage = usageFromPayload(
    payload,
    promptFallback,
    text ? estimateTokensFromText(text) : 0,
  );

  if (!text) {
    throw new AiProviderCallError(`${opts.provider} empty completion`, {
      provider: opts.provider,
      model: opts.model,
      usage,
    });
  }

  return {
    text,
    provider: opts.provider,
    model: opts.model,
    usage,
    raw: payload,
  };
}
