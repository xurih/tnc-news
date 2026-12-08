import type { AiProviderId } from './types';

/** Workers AI neuron rates per 1M tokens (from Cloudflare pricing docs). */
const WORKERS_AI_NEURONS_PER_M: Record<string, { input: number; output: number }> = {
  '@cf/qwen/qwen3-30b-a3b-fp8': { input: 4625, output: 30475 },
  // Approximate until Cloudflare publishes exact neuron sheet for qwen3.8-27b.
  '@cf/qwen/qwen3.8-27b': { input: 4800, output: 31000 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { input: 11000, output: 34000 },
  '@cf/meta/llama-3.2-3b-instruct': { input: 5100, output: 33500 },
  '@cf/meta/llama-3.2-1b-instruct': { input: 2700, output: 20100 },
};

/** USD per 1M tokens for paid overage estimates (Workers AI list prices). */
const WORKERS_AI_USD_PER_M: Record<string, { input: number; output: number }> = {
  '@cf/qwen/qwen3-30b-a3b-fp8': { input: 0.0509, output: 0.335 },
  '@cf/qwen/qwen3.8-27b': { input: 0.055, output: 0.35 },
  '@cf/meta/llama-3.2-3b-instruct': { input: 0.0509, output: 0.335 },
  '@cf/meta/llama-3.2-1b-instruct': { input: 0.027, output: 0.201 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { input: 0.27, output: 0.85 },
};

/** $0.011 per 1,000 Neurons above free allocation. */
export const WORKERS_AI_USD_PER_1K_NEURONS = 0.011;
/** Account free pool is 10k/day shared; TNC self-caps far below to protect other apps. */
export const WORKERS_AI_ACCOUNT_FREE_NEURONS_PER_DAY = 10_000;
/** Hard TNC-only backup ceiling when Workers AI is optionally enabled. */
export const TNC_WORKERS_AI_NEURON_CAP = 1_500;

export function estimateWorkersAiNeurons(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const rates = WORKERS_AI_NEURONS_PER_M[model] || { input: 8000, output: 40000 };
  return (promptTokens / 1_000_000) * rates.input + (completionTokens / 1_000_000) * rates.output;
}

export function estimateWorkersAiListUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const rates = WORKERS_AI_USD_PER_M[model] || { input: 0.1, output: 0.4 };
  return (promptTokens / 1_000_000) * rates.input + (completionTokens / 1_000_000) * rates.output;
}

/**
 * Convert neurons to billable USD after free daily allocation.
 * Within free allocation → $0. Overage only when free_only is off and paid plan allowed.
 */
export function neuronsToBillableUsd(
  neuronsUsedTodayBefore: number,
  neuronsThisCall: number,
  freeDailyNeurons: number,
  allowPaid: boolean,
): number {
  if (!allowPaid) return 0;
  const freeLeft = Math.max(freeDailyNeurons - neuronsUsedTodayBefore, 0);
  const billableNeurons = Math.max(neuronsThisCall - freeLeft, 0);
  return (billableNeurons / 1000) * WORKERS_AI_USD_PER_1K_NEURONS;
}

/** Rough token estimate when provider does not return usage. */
export function estimateTokensFromText(text: string): number {
  // CJK-heavy: ~1.5 chars/token; Latin: ~4 chars/token. Blend.
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const other = Math.max(text.length - cjk, 0);
  return Math.max(1, Math.ceil(cjk / 1.5 + other / 4));
}

export function providerDefaultModels(id: AiProviderId): string[] {
  switch (id) {
    case 'workers_ai':
      return [
        '@cf/qwen/qwen3-30b-a3b-fp8',
        '@cf/qwen/qwen3.8-27b',
        '@cf/meta/llama-3.2-3b-instruct',
        '@cf/meta/llama-3.2-1b-instruct',
      ];
    case 'groq':
      return ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'qwen/qwen3-32b'];
    case 'nvidia':
      return ['meta/llama-3.1-8b-instruct', 'qwen/qwen2.5-7b-instruct'];
    case 'openrouter':
      return ['qwen/qwen3-30b-a3b', 'meta-llama/llama-3.2-3b-instruct:free'];
    case 'gemini':
      return ['gemini-2.0-flash', 'gemini-2.0-flash-lite'];
    case 'ollama':
      return ['qwen2.5:7b', 'llama3.2:3b'];
    default:
      return [];
  }
}
