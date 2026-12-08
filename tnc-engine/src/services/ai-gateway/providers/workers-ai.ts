import type { Env } from '../../../env';
import {
  estimateTokensFromText,
  estimateWorkersAiNeurons,
  neuronsToBillableUsd,
} from '../pricing';
import type { AiCompletionRequest, AiCompletionResult } from '../types';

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

  const result = await (env.AI as { run: (m: string, i: unknown) => Promise<unknown> }).run(
    opts.model,
    input,
  );
  const text = coerceText(result);
  if (!text.trim()) throw new Error(`empty response from ${opts.model}`);

  const usage = readUsage(result);
  const promptTokens =
    usage?.prompt ??
    estimateTokensFromText(req.messages.map((m) => m.content).join('\n'));
  const completionTokens = usage?.completion ?? estimateTokensFromText(text);
  const neurons = estimateWorkersAiNeurons(opts.model, promptTokens, completionTokens);
  const costUsd = neuronsToBillableUsd(
    opts.neuronsUsedToday,
    neurons,
    opts.freeNeuronLimit,
    opts.allowPaid,
  );

  return {
    text,
    provider: 'workers_ai',
    model: opts.model,
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      neurons,
      costUsd,
      freeTier: costUsd <= 0,
    },
    raw: result,
  };
}
