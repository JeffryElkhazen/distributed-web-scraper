import type { LlmProviderName, ModelOperation } from './types.js';

export interface ModelPricing {
  readonly inputPer1M: number;
  readonly outputPer1M: number;
}

/**
 * Published USD pricing per 1M tokens for hosted reference models.
 * Local Ollama models cost $0, while hosted-equivalent cost uses these rates for comparison.
 */
export const MODEL_PRICING_PER_1M_TOKENS: Readonly<Record<string, ModelPricing>> = Object.freeze({
  'gpt-4o-mini': Object.freeze({ inputPer1M: 0.15, outputPer1M: 0.6 }),
  'gpt-4o': Object.freeze({ inputPer1M: 2.5, outputPer1M: 10.0 }),
  'text-embedding-3-small': Object.freeze({ inputPer1M: 0.02, outputPer1M: 0 }),
  'text-embedding-3-large': Object.freeze({ inputPer1M: 0.13, outputPer1M: 0 }),
});

const DEFAULT_HOSTED_EMBED_MODEL = 'text-embedding-3-small';
const DEFAULT_HOSTED_CHAT_MODEL = 'gpt-4o-mini';

/**
 * Conservative ~4 chars/token heuristic when a provider omits token counts.
 */
export function estimateTokens(text: string): number {
  if (!text) {
    return 0;
  }
  return Math.ceil(text.length / 4);
}

/**
 * Computes actual USD cost for a model invocation ($0 for local Ollama).
 */
export function computeCostUsd(input: {
  readonly provider: LlmProviderName;
  readonly model: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
}): number {
  if (input.provider === 'ollama') {
    return 0;
  }
  const pricing = MODEL_PRICING_PER_1M_TOKENS[input.model];
  if (!pricing) {
    return 0;
  }
  const inputCost = (Math.max(0, input.promptTokens) / 1_000_000) * pricing.inputPer1M;
  const outputCost = (Math.max(0, input.completionTokens) / 1_000_000) * pricing.outputPer1M;
  return Number((inputCost + outputCost).toFixed(8));
}

/**
 * Computes what the same token volume would cost on a baseline hosted OpenAI model.
 */
export function computeHostedEquivalentCostUsd(input: {
  readonly operation: ModelOperation;
  readonly promptTokens: number;
  readonly completionTokens: number;
}): number {
  const referenceModel =
    input.operation === 'embed' ? DEFAULT_HOSTED_EMBED_MODEL : DEFAULT_HOSTED_CHAT_MODEL;
  return computeCostUsd({
    provider: 'openai',
    model: referenceModel,
    promptTokens: input.promptTokens,
    completionTokens: input.completionTokens,
  });
}

export interface UsageLogEntry {
  readonly provider: LlmProviderName;
  readonly model: string;
  readonly operation: ModelOperation;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly estimatedCostUsd: number;
  readonly hostedEquivalentCostUsd: number;
  readonly cached: boolean;
  readonly latencyMs: number;
  readonly jobType?: string | undefined;
}

export interface OperationSummary {
  readonly calls: number;
  readonly cacheHits: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly estimatedCostUsd: number;
  readonly hostedEquivalentCostUsd: number;
}

export interface UsageSummary {
  readonly totalCalls: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly totalPromptTokens: number;
  readonly totalCompletionTokens: number;
  readonly totalEstimatedCostUsd: number;
  readonly totalHostedEquivalentCostUsd: number;
  readonly byOperation: Readonly<Record<string, OperationSummary>>;
  readonly byModel: Readonly<Record<string, OperationSummary>>;
}

export interface UsageRecorder {
  record(entry: UsageLogEntry): void | Promise<void>;
}

interface MutableBucket {
  calls: number;
  cacheHits: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  hostedEquivalentCostUsd: number;
}

function createEmptyBucket(): MutableBucket {
  return {
    calls: 0,
    cacheHits: 0,
    promptTokens: 0,
    completionTokens: 0,
    estimatedCostUsd: 0,
    hostedEquivalentCostUsd: 0,
  };
}

function addEntryToBucket(bucket: MutableBucket, entry: UsageLogEntry): void {
  bucket.calls += 1;
  bucket.cacheHits += entry.cached ? 1 : 0;
  bucket.promptTokens += entry.promptTokens;
  bucket.completionTokens += entry.completionTokens;
  bucket.estimatedCostUsd += entry.estimatedCostUsd;
  bucket.hostedEquivalentCostUsd += entry.hostedEquivalentCostUsd;
}

function freezeBuckets(
  buckets: Map<string, MutableBucket>,
): Readonly<Record<string, OperationSummary>> {
  const out: Record<string, OperationSummary> = {};
  for (const [key, bucket] of buckets.entries()) {
    out[key] = Object.freeze({
      calls: bucket.calls,
      cacheHits: bucket.cacheHits,
      promptTokens: bucket.promptTokens,
      completionTokens: bucket.completionTokens,
      estimatedCostUsd: Number(bucket.estimatedCostUsd.toFixed(8)),
      hostedEquivalentCostUsd: Number(bucket.hostedEquivalentCostUsd.toFixed(8)),
    });
  }
  return Object.freeze(out);
}

/**
 * In-memory ledger collecting model invocations for reporting and unit tests.
 */
export class InMemoryUsageLedger implements UsageRecorder {
  private readonly entries: UsageLogEntry[] = [];

  record(entry: UsageLogEntry): void {
    this.entries.push(Object.freeze({ ...entry }));
  }

  getEntries(): readonly UsageLogEntry[] {
    return Object.freeze([...this.entries]);
  }

  summarize(): UsageSummary {
    let cacheHits = 0;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalEstimatedCostUsd = 0;
    let totalHostedEquivalentCostUsd = 0;

    const byOperation = new Map<string, MutableBucket>();
    const byModel = new Map<string, MutableBucket>();

    for (const entry of this.entries) {
      if (entry.cached) {
        cacheHits += 1;
      }
      totalPromptTokens += entry.promptTokens;
      totalCompletionTokens += entry.completionTokens;
      totalEstimatedCostUsd += entry.estimatedCostUsd;
      totalHostedEquivalentCostUsd += entry.hostedEquivalentCostUsd;

      const opBucket = byOperation.get(entry.operation) ?? createEmptyBucket();
      addEntryToBucket(opBucket, entry);
      byOperation.set(entry.operation, opBucket);

      const modelBucket = byModel.get(entry.model) ?? createEmptyBucket();
      addEntryToBucket(modelBucket, entry);
      byModel.set(entry.model, modelBucket);
    }

    const totalCalls = this.entries.length;
    return Object.freeze({
      totalCalls,
      cacheHits,
      cacheMisses: totalCalls - cacheHits,
      totalPromptTokens,
      totalCompletionTokens,
      totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(8)),
      totalHostedEquivalentCostUsd: Number(totalHostedEquivalentCostUsd.toFixed(8)),
      byOperation: freezeBuckets(byOperation),
      byModel: freezeBuckets(byModel),
    });
  }
}
