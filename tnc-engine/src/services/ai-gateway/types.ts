export type AiProviderId =
  | 'workers_ai'
  | 'groq'
  | 'nvidia'
  | 'openrouter'
  | 'gemini'
  | 'ollama';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiCompletionRequest {
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  /** Preferred model id for the provider; gateway may fall back. */
  model?: string;
}

export interface AiCompletionUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Workers AI neuron estimate (0 for non-neuron providers). */
  neurons: number;
  /** USD charged beyond free tier (0 when free_only / within free allocation). */
  costUsd: number;
  freeTier: boolean;
}

export interface AiCompletionResult {
  text: string;
  provider: AiProviderId;
  model: string;
  usage: AiCompletionUsage;
  raw?: unknown;
}

export interface ProviderUsageToday {
  success: number;
  failed: number;
  paused: number;
  promptTokens: number;
  completionTokens: number;
  callsUsed: number;
  callLimit: number;
  callsRemaining: number;
  successRate: number;
  /** Soft health 0–100 from recent success + remaining free capacity. */
  healthScore: number;
}

export interface ProviderHealth {
  id: AiProviderId;
  label: string;
  enabled: boolean;
  termsOk: boolean;
  /** Operator confirmed this is a free-tier / non-billing account. */
  freeAccountOk: boolean;
  /** When true, paid model routes are refused before any API call. */
  forbidPaidRoutes: boolean;
  secretConfigured: boolean;
  freeCapable: boolean;
  /** Ready for live calls: enabled + terms + free-account + secret (Workers AI uses binding). */
  ready: boolean;
  models: string[];
  notes: string;
  usageToday?: ProviderUsageToday;
}

export interface AiGatewayStatus {
  freeOnlyMode: boolean;
  primaryProvider: AiProviderId;
  primaryModel: string;
  fallbackModel: string;
  pauseOnQuota: boolean;
  quota: {
    day: string;
    neuronsReserved: number;
    neuronsCommitted: number;
    neuronsLimit: number;
    neuronsRemaining: number;
    callsReserved: number;
    callsCommitted: number;
    callsLimit: number;
    callsRemaining: number;
    costReservedUsd: number;
    costCommittedUsd: number;
    costLimitUsd: number;
    costRemainingUsd: number;
  };
  today: {
    success: number;
    failed: number;
    paused: number;
    promptTokens: number;
    completionTokens: number;
    neurons: number;
    costUsd: number;
    successRate: number;
  };
  providers: ProviderHealth[];
  isolation?: {
    workersAiBackupOnly: boolean;
    tncWorkersAiNeuronCap: number;
    accountIsolationMode: boolean;
  };
}

export class AiQuotaPausedError extends Error {
  readonly code = 'ai_quota_paused';
  constructor(message: string) {
    super(message);
    this.name = 'AiQuotaPausedError';
  }
}

export class AiProviderDisabledError extends Error {
  readonly code = 'ai_provider_disabled';
  constructor(message: string) {
    super(message);
    this.name = 'AiProviderDisabledError';
  }
}

/** Provider call failed after the remote may have consumed tokens/neurons. */
export class AiProviderCallError extends Error {
  readonly code = 'ai_provider_call_failed';
  readonly usage?: AiCompletionUsage;
  readonly provider: AiProviderId;
  readonly model: string;

  constructor(
    message: string,
    opts: { provider: AiProviderId; model: string; usage?: AiCompletionUsage },
  ) {
    super(message);
    this.name = 'AiProviderCallError';
    this.provider = opts.provider;
    this.model = opts.model;
    this.usage = opts.usage;
  }
}
