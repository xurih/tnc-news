import type { AiProviderId } from './types';
import { estimateTokensFromText } from './tokens';

/** Workers AI neuron rates per 1M tokens (Cloudflare Workers AI pricing docs). */
const WORKERS_AI_NEURONS_PER_M: Record<string, { input: number; output: number }> = {
  '@cf/qwen/qwen3.8-27b': { input: 40909, output: 290909 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { input: 11000, output: 34000 },
  '@cf/meta/llama-3.2-3b-instruct': { input: 4625, output: 30475 },
  '@cf/meta/llama-3.2-1b-instruct': { input: 2457, output: 18252 },
  '@cf/meta/llama-3.1-8b-instruct-fp8-fast': { input: 4119, output: 34868 },
  // Legacy / deprecated ids kept for historical usage rows.
  '@cf/qwen/qwen3-30b-a3b-fp8': { input: 4625, output: 30475 },
};

/** USD per 1M tokens for paid overage estimates (Workers AI list prices). */
const WORKERS_AI_USD_PER_M: Record<string, { input: number; output: number }> = {
  '@cf/qwen/qwen3.8-27b': { input: 0.45, output: 3.2 },
  '@cf/meta/llama-3.2-3b-instruct': { input: 0.051, output: 0.335 },
  '@cf/meta/llama-3.2-1b-instruct': { input: 0.027, output: 0.201 },
  '@cf/meta/llama-3.1-8b-instruct-fp8-fast': { input: 0.045, output: 0.384 },
  '@cf/meta/llama-4-scout-17b-16e-instruct': { input: 0.27, output: 0.85 },
  '@cf/qwen/qwen3-30b-a3b-fp8': { input: 0.0509, output: 0.335 },
};

/** Conservative fallback when model rates are unknown — prefer over under-reserving. */
const UNKNOWN_WORKERS_AI_NEURONS = { input: 50000, output: 300000 };

/** $0.011 per 1,000 Neurons above free allocation. */
export const WORKERS_AI_USD_PER_1K_NEURONS = 0.011;
/** Account free pool is 10k/day shared; TNC self-caps far below to protect other apps. */
export const WORKERS_AI_ACCOUNT_FREE_NEURONS_PER_DAY = 10_000;
/** Hard TNC-only backup ceiling when Workers AI is optionally enabled. */
export const TNC_WORKERS_AI_NEURON_CAP = 1_500;
/** Default max output tokens used for worst-case preflight when request omits it. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 1800;

export { estimateTokensFromText };

export function workersAiNeuronRates(model: string): { input: number; output: number } {
  return WORKERS_AI_NEURONS_PER_M[model] || UNKNOWN_WORKERS_AI_NEURONS;
}

export function estimateWorkersAiNeurons(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const rates = workersAiNeuronRates(model);
  return (promptTokens / 1_000_000) * rates.input + (completionTokens / 1_000_000) * rates.output;
}

export function estimateWorkersAiListUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const rates = WORKERS_AI_USD_PER_M[model] || { input: 0.5, output: 3.5 };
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

export interface WorstCaseEstimate {
  promptTokens: number;
  maxOutputTokens: number;
  neurons: number;
  /** Billable USD if this call were allowed to go past free allocation. */
  billableUsd: number;
  /** True when FREE_ONLY must refuse this call before any network/AI binding invoke. */
  wouldIncurPaidSpend: boolean;
}

/**
 * Reserve against the worst-case usage for this call (full max_tokens output).
 * Must run before any provider API call so concurrent callers cannot overshoot caps.
 */
export function estimateWorstCaseUsage(opts: {
  provider: AiProviderId;
  model: string;
  promptText: string;
  maxTokens?: number;
  neuronsAlreadyCounted: number;
  freeNeuronLimit: number;
  allowPaid: boolean;
}): WorstCaseEstimate {
  const promptTokens = estimateTokensFromText(opts.promptText);
  const maxOutputTokens = Math.max(1, opts.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS);

  if (opts.provider !== 'workers_ai') {
    // Independent free APIs: $0 when allowlisted/free-tier; paid spend never allowed in FREE_ONLY.
    return {
      promptTokens,
      maxOutputTokens,
      neurons: 0,
      billableUsd: 0,
      wouldIncurPaidSpend: false,
    };
  }

  const rawNeurons = estimateWorkersAiNeurons(opts.model, promptTokens, maxOutputTokens);
  // +10% safety margin so concurrent preflights never under-reserve vs actual.
  const neurons = Math.ceil(rawNeurons * 1.1 * 1000) / 1000;
  const billableUsd = neuronsToBillableUsd(
    opts.neuronsAlreadyCounted,
    neurons,
    opts.freeNeuronLimit,
    true, // compute hypothetical paid overage even in free-only to decide block
  );
  const fitsFreeNeurons =
    opts.neuronsAlreadyCounted + neurons <= opts.freeNeuronLimit + 1e-9;
  const wouldIncurPaidSpend = !fitsFreeNeurons || billableUsd > 0;

  return {
    promptTokens,
    maxOutputTokens,
    neurons,
    billableUsd: opts.allowPaid ? billableUsd : wouldIncurPaidSpend ? billableUsd : 0,
    wouldIncurPaidSpend: opts.allowPaid ? false : wouldIncurPaidSpend,
  };
}

export function providerDefaultModels(id: AiProviderId): string[] {
  switch (id) {
    case 'workers_ai':
      return [
        '@cf/qwen/qwen3.8-27b',
        '@cf/meta/llama-3.1-8b-instruct-fp8-fast',
        '@cf/meta/llama-3.2-3b-instruct',
        '@cf/meta/llama-3.2-1b-instruct',
      ];
    case 'groq':
      return ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant'];
    case 'nvidia':
      return ['meta/llama-3.1-8b-instruct', 'qwen/qwen2.5-7b-instruct'];
    case 'openrouter':
      return [
        'recursive/flint-v1.1:free',
        'nvidia/nemotron-3-ultra-550b-a55b:free',
        'openrouter/free',
      ];
    case 'gemini':
      return ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.8-flash'];
    case 'ollama':
      return ['qwen2.5:7b', 'llama3.2:3b'];
    default:
      return [];
  }
}
