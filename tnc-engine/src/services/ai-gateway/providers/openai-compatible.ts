import type { AiProviderId } from '../types';
import { estimateTokensFromText } from '../pricing';
import type { AiCompletionRequest, AiCompletionResult } from '../types';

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
}): Promise<AiCompletionResult> {
  const url = `${opts.baseUrl.replace(/\/$/, '')}/chat/completions`;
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
    }),
  });

  const rawText = await res.text();
  let payload: unknown = null;
  try {
    payload = rawText ? JSON.parse(rawText) : null;
  } catch {
    throw new Error(`${opts.provider} non-JSON HTTP ${res.status}: ${rawText.slice(0, 200)}`);
  }
  if (!res.ok) {
    const err =
      (payload as { error?: { message?: string } } | null)?.error?.message ||
      rawText.slice(0, 300) ||
      `HTTP ${res.status}`;
    throw new Error(`${opts.provider} API error: ${err}`);
  }

  const choice = (payload as { choices?: Array<{ message?: { content?: string } }> })?.choices?.[0];
  const text = choice?.message?.content?.trim() || '';
  if (!text) throw new Error(`${opts.provider} empty completion`);

  const usage = (payload as { usage?: Record<string, number> })?.usage;
  const promptTokens =
    Number(usage?.prompt_tokens || 0) ||
    estimateTokensFromText(opts.req.messages.map((m) => m.content).join('\n'));
  const completionTokens = Number(usage?.completion_tokens || 0) || estimateTokensFromText(text);

  return {
    text,
    provider: opts.provider,
    model: opts.model,
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      neurons: 0,
      costUsd: 0, // paid pricing only applied when free_only is off and provider terms allow
      freeTier: true,
    },
    raw: payload,
  };
}
