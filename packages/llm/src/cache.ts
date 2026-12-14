import { createHash } from 'node:crypto';
import { computeHostedEquivalentCostUsd, type UsageRecorder } from './cost.js';
import { parseAndValidateJson } from './json-parser.js';
import type {
  ChatJsonInput,
  ChatJsonResult,
  ChatMessage,
  ChatTextInput,
  ChatTextResult,
  EmbedInput,
  EmbedResult,
  LlmProviderName,
  ModelOperation,
  ModelProvider,
  TokenUsage,
} from './types.js';

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

export function computeModelCacheKey(input: {
  readonly provider: LlmProviderName;
  readonly model: string;
  readonly operation: ModelOperation;
  readonly promptVersion: string;
  readonly contentHash: string;
}): string {
  const canonical = JSON.stringify([
    input.provider,
    input.model,
    input.operation,
    input.promptVersion,
    input.contentHash,
  ]);
  return sha256Hex(canonical);
}

export interface ModelCacheRecord {
  readonly cacheKey: string;
  readonly provider: LlmProviderName;
  readonly model: string;
  readonly operation: ModelOperation;
  readonly promptVersion: string;
  readonly contentHash: string;
  readonly responseJson?: unknown;
  readonly embedding?: readonly number[] | undefined;
  readonly promptTokens: number;
  readonly completionTokens: number;
}

export interface ModelCacheStore {
  get(cacheKey: string): Promise<ModelCacheRecord | null>;
  set(record: ModelCacheRecord): Promise<void>;
}

/**
 * In-memory ModelCacheStore for unit tests and local single-process runs.
 */
export class InMemoryModelCacheStore implements ModelCacheStore {
  private readonly store = new Map<string, ModelCacheRecord>();

  async get(cacheKey: string): Promise<ModelCacheRecord | null> {
    return this.store.get(cacheKey) ?? null;
  }

  async set(record: ModelCacheRecord): Promise<void> {
    this.store.set(record.cacheKey, Object.freeze({ ...record }));
  }
}

function hashMessages(messages: readonly ChatMessage[], temperature?: number): string {
  return sha256Hex(JSON.stringify({ messages, temperature: temperature ?? null }));
}

function buildUsage(promptTokens: number, completionTokens: number): TokenUsage {
  return Object.freeze({
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
  });
}

async function recordUsage(
  recorder: UsageRecorder | undefined,
  entry: {
    readonly provider: LlmProviderName;
    readonly model: string;
    readonly operation: ModelOperation;
    readonly usage: TokenUsage;
    readonly estimatedCostUsd: number;
    readonly cached: boolean;
    readonly latencyMs: number;
    readonly jobType?: string | undefined;
  },
): Promise<void> {
  if (!recorder) {
    return;
  }
  await recorder.record({
    provider: entry.provider,
    model: entry.model,
    operation: entry.operation,
    promptTokens: entry.usage.promptTokens,
    completionTokens: entry.usage.completionTokens,
    estimatedCostUsd: entry.estimatedCostUsd,
    hostedEquivalentCostUsd: computeHostedEquivalentCostUsd({
      operation: entry.operation,
      promptTokens: entry.usage.promptTokens,
      completionTokens: entry.usage.completionTokens,
    }),
    cached: entry.cached,
    latencyMs: entry.latencyMs,
    ...(entry.jobType !== undefined ? { jobType: entry.jobType } : {}),
  });
}

/**
 * Wraps any ModelProvider with deterministic content-hash caching and token/cost logging.
 */
export function createCachedModelProvider(deps: {
  readonly provider: ModelProvider;
  readonly cacheStore: ModelCacheStore;
  readonly usageLedger?: UsageRecorder | undefined;
}): ModelProvider {
  const { provider, cacheStore, usageLedger } = deps;

  return Object.freeze({
    name: provider.name,
    llmModel: provider.llmModel,
    embeddingModel: provider.embeddingModel,
    embeddingDimensions: provider.embeddingDimensions,

    async embed(input: EmbedInput): Promise<EmbedResult> {
      const startedAt = Date.now();
      const contentHash = sha256Hex(input.text);
      const cacheKey = computeModelCacheKey({
        provider: provider.name,
        model: provider.embeddingModel,
        operation: 'embed',
        promptVersion: 'embed-v1',
        contentHash,
      });

      const hit = await cacheStore.get(cacheKey);
      if (hit?.embedding && hit.embedding.length === provider.embeddingDimensions) {
        const usage = buildUsage(hit.promptTokens, hit.completionTokens);
        const latencyMs = Math.max(0, Date.now() - startedAt);
        await recordUsage(usageLedger, {
          provider: provider.name,
          model: provider.embeddingModel,
          operation: 'embed',
          usage,
          estimatedCostUsd: 0,
          cached: true,
          latencyMs,
          jobType: input.jobType,
        });
        return Object.freeze({
          provider: provider.name,
          model: provider.embeddingModel,
          dimensions: hit.embedding.length,
          vector: Object.freeze([...hit.embedding]),
          usage,
          estimatedCostUsd: 0,
          cached: true,
          latencyMs,
        });
      }

      const fresh = await provider.embed(input);
      await cacheStore.set({
        cacheKey,
        provider: provider.name,
        model: provider.embeddingModel,
        operation: 'embed',
        promptVersion: 'embed-v1',
        contentHash,
        embedding: fresh.vector,
        promptTokens: fresh.usage.promptTokens,
        completionTokens: fresh.usage.completionTokens,
      });
      await recordUsage(usageLedger, {
        provider: provider.name,
        model: fresh.model,
        operation: 'embed',
        usage: fresh.usage,
        estimatedCostUsd: fresh.estimatedCostUsd,
        cached: false,
        latencyMs: fresh.latencyMs,
        jobType: input.jobType,
      });
      return fresh;
    },

    async chatText(input: ChatTextInput): Promise<ChatTextResult> {
      const startedAt = Date.now();
      const promptVersion = input.promptVersion ?? '1.0';
      const contentHash = hashMessages(input.messages, input.temperature);
      const cacheKey = computeModelCacheKey({
        provider: provider.name,
        model: provider.llmModel,
        operation: 'chat_text',
        promptVersion,
        contentHash,
      });

      const hit = await cacheStore.get(cacheKey);
      if (hit && typeof hit.responseJson === 'string') {
        const usage = buildUsage(hit.promptTokens, hit.completionTokens);
        const latencyMs = Math.max(0, Date.now() - startedAt);
        await recordUsage(usageLedger, {
          provider: provider.name,
          model: provider.llmModel,
          operation: 'chat_text',
          usage,
          estimatedCostUsd: 0,
          cached: true,
          latencyMs,
          jobType: input.jobType,
        });
        return Object.freeze({
          provider: provider.name,
          model: provider.llmModel,
          text: hit.responseJson,
          usage,
          estimatedCostUsd: 0,
          cached: true,
          latencyMs,
        });
      }

      const fresh = await provider.chatText(input);
      await cacheStore.set({
        cacheKey,
        provider: provider.name,
        model: provider.llmModel,
        operation: 'chat_text',
        promptVersion,
        contentHash,
        responseJson: fresh.text,
        promptTokens: fresh.usage.promptTokens,
        completionTokens: fresh.usage.completionTokens,
      });
      await recordUsage(usageLedger, {
        provider: provider.name,
        model: fresh.model,
        operation: 'chat_text',
        usage: fresh.usage,
        estimatedCostUsd: fresh.estimatedCostUsd,
        cached: false,
        latencyMs: fresh.latencyMs,
        jobType: input.jobType,
      });
      return fresh;
    },

    async chatJson<T>(input: ChatJsonInput<T>): Promise<ChatJsonResult<T>> {
      const startedAt = Date.now();
      const promptVersion = input.promptVersion ?? '1.0';
      const contentHash = hashMessages(input.messages, input.temperature);
      const cacheKey = computeModelCacheKey({
        provider: provider.name,
        model: provider.llmModel,
        operation: 'chat_json',
        promptVersion,
        contentHash,
      });

      const hit = await cacheStore.get(cacheKey);
      if (hit && typeof hit.responseJson === 'string') {
        const data = parseAndValidateJson(hit.responseJson, input.schema, provider.name);
        const usage = buildUsage(hit.promptTokens, hit.completionTokens);
        const latencyMs = Math.max(0, Date.now() - startedAt);
        await recordUsage(usageLedger, {
          provider: provider.name,
          model: provider.llmModel,
          operation: 'chat_json',
          usage,
          estimatedCostUsd: 0,
          cached: true,
          latencyMs,
          jobType: input.jobType,
        });
        return Object.freeze({
          provider: provider.name,
          model: provider.llmModel,
          data,
          rawText: hit.responseJson,
          usage,
          estimatedCostUsd: 0,
          cached: true,
          latencyMs,
        });
      }

      const fresh = await provider.chatJson(input);
      await cacheStore.set({
        cacheKey,
        provider: provider.name,
        model: provider.llmModel,
        operation: 'chat_json',
        promptVersion,
        contentHash,
        responseJson: fresh.rawText,
        promptTokens: fresh.usage.promptTokens,
        completionTokens: fresh.usage.completionTokens,
      });
      await recordUsage(usageLedger, {
        provider: provider.name,
        model: fresh.model,
        operation: 'chat_json',
        usage: fresh.usage,
        estimatedCostUsd: fresh.estimatedCostUsd,
        cached: false,
        latencyMs: fresh.latencyMs,
        jobType: input.jobType,
      });
      return fresh;
    },
  });
}
