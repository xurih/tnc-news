import type { Env } from '../../../env';
import {
  estimateTokensFromText,
  estimateWorkersAiNeurons,
  neuronsToBillableUsd,
} from '../pricing';
import type { AiCompletionRequest, AiCompletionResult, AiCompletionUsage } from '../types';
import { AiProviderCallError } from '../types';

function coerceText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  const obj = result as Record<string, unknown>;
  if (typeof obj.response === 'string') return obj.response;
  if (typeof obj.text === 'string') return obj.text;
  if (typeof obj.result === 'string') return obj.result;
  // Some catalog models return OpenAI-style choices.
  const choices = obj.choices as Array<{ message?: { content?: string }; text?: string }> | undefined;
  if (Array.isArray(choices) && choices[0]) {
    const c = choices[0];
    if (c.message?.content) return c.message.content;
    if (typeof c.text === 'string') return c.text;
  }
  // Reasoning models may nest output.
  if (Array.isArray(obj.output)) {
    const parts = (obj.output as Array<{ content?: Array<{ text?: string }> | string; text?: string }>)
      .map((p) => {
        if (typeof p.text === 'string') return p.text;
        if (typeof p.content === 'string') return p.content;
        if (Array.isArray(p.content)) return p.content.map((x) => x.text || '').join('');
        return '';
      })
      .join('');
    if (parts.trim()) return parts;
  }
  return '';
}

function readUsage(result: unknown): { prompt: number; completion: number } | null {
  if (!result || typeof result !== 'object') return null;
  const u = (result as { usage?: Record<string, number> }).usage;
  if (!u) return null;
  const prompt = Number(u.prompt_tokens ?? u.promptTokens ?? 0) || 0;
  const completion = Number(u.completion_tokens ?? u.completionTokens ?? 0) || 0;
  if (prompt + completion <= 0) return null;
  return { prompt, completion };
}

function buildUsage(
  model: string,
  promptTokens: number,
  completionTokens: number,
  neuronsUsedToday: number,
  freeNeuronLimit: number,
  allowPaid: boolean,
): AiCompletionUsage {
  const neurons = estimateWorkersAiNeurons(model, promptTokens, completionTokens);
  const costUsd = neuronsToBillableUsd(
    neuronsUsedToday,
    neurons,
    freeNeuronLimit,
    allowPaid,
  );
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    neurons,
    costUsd,
    freeTier: costUsd <= 0,
  };
}

export async function runWorkersAiCompletion(
  env: Env,
  req: AiCompletionRequest,
  opts: {
    model: string;
    neuronsUsedToday: number;
    freeNeuronLimit: number;
    allowPaid: boolean;
  },
): Promise<AiCompletionResult> {
  if (!env.AI) throw new Error('Workers AI binding missing');

  const input = {
    messages: req.messages,
    max_tokens: req.maxTokens ?? 900,
    temperature: req.temperature ?? 0.2,
  };

  let result: unknown;
  try {
    result = await (env.AI as { run: (m: string, i: unknown) => Promise<unknown> }).run(
      opts.model,
      input,
    );
  } catch (error) {
    const promptTokens = estimateTokensFromText(req.messages.map((m) => m.content).join('\n'));
    // Binding threw after dispatch — charge worst-case prompt + 0 completion when unknown.
    const usage = buildUsage(
      opts.model,
      promptTokens,
      0,
      opts.neuronsUsedToday,
      opts.freeNeuronLimit,
      opts.allowPaid,
    );
    throw new AiProviderCallError(
      error instanceof Error ? error.message : String(error),
      { provider: 'workers_ai', model: opts.model, usage },
    );
  }

  const text = coerceText(result);
  const usageRaw = readUsage(result);
  const promptTokens =
    usageRaw?.prompt ??
    estimateTokensFromText(req.messages.map((m) => m.content).join('\n'));
  const completionTokens =
    usageRaw?.completion ?? (text.trim() ? estimateTokensFromText(text) : 0);
  const usage = buildUsage(
    opts.model,
    promptTokens,
    completionTokens,
    opts.neuronsUsedToday,
    opts.freeNeuronLimit,
    opts.allowPaid,
  );

  if (!text.trim()) {
    throw new AiProviderCallError(`empty response from ${opts.model}`, {
      provider: 'workers_ai',
      model: opts.model,
      usage,
    });
  }

  return {
    text,
    provider: 'workers_ai',
    model: opts.model,
    usage,
    raw: result,
  };
}
