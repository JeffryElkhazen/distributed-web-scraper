import type { z } from 'zod';

export type LlmProviderName = 'ollama' | 'openai';

export type ModelOperation = 'embed' | 'chat_text' | 'chat_json';

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface TokenUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
}

export interface EmbedInput {
  readonly text: string;
  readonly jobType?: string | undefined;
}

export interface EmbedResult {
  readonly provider: LlmProviderName;
  readonly model: string;
  readonly dimensions: number;
  readonly vector: readonly number[];
  readonly usage: TokenUsage;
  readonly estimatedCostUsd: number;
  readonly cached: boolean;
  readonly latencyMs: number;
}

export interface ChatTextInput {
  readonly messages: readonly ChatMessage[];
  readonly temperature?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly promptVersion?: string | undefined;
  readonly jobType?: string | undefined;
}

export interface ChatTextResult {
  readonly provider: LlmProviderName;
  readonly model: string;
  readonly text: string;
  readonly usage: TokenUsage;
  readonly estimatedCostUsd: number;
  readonly cached: boolean;
  readonly latencyMs: number;
}

export interface ChatJsonInput<T> {
  readonly messages: readonly ChatMessage[];
  readonly schema: z.ZodType<T>;
  readonly temperature?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly promptVersion?: string | undefined;
  readonly jobType?: string | undefined;
}

export interface ChatJsonResult<T> {
  readonly provider: LlmProviderName;
  readonly model: string;
  readonly data: T;
  readonly rawText: string;
  readonly usage: TokenUsage;
  readonly estimatedCostUsd: number;
  readonly cached: boolean;
  readonly latencyMs: number;
}

export interface ModelProvider {
  readonly name: LlmProviderName;
  readonly llmModel: string;
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;
  embed(input: EmbedInput): Promise<EmbedResult>;
  chatText(input: ChatTextInput): Promise<ChatTextResult>;
  chatJson<T>(input: ChatJsonInput<T>): Promise<ChatJsonResult<T>>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Error thrown by a ModelProvider when an HTTP or transport call fails.
 * Carries `retryable` and optional `statusCode` for worker retry classification.
 */
export class ModelProviderError extends Error {
  readonly provider: LlmProviderName;
  readonly retryable: boolean;
  readonly statusCode: number | undefined;

  constructor(
    message: string,
    options: {
      readonly provider: LlmProviderName;
      readonly retryable: boolean;
      readonly statusCode?: number | undefined;
    },
  ) {
    super(message);
    this.name = 'ModelProviderError';
    this.provider = options.provider;
    this.retryable = options.retryable;
    this.statusCode = options.statusCode;
  }
}

/**
 * Error thrown when an LLM returns malformed JSON or JSON failing Zod validation.
 * Marked retryable so worker queues can retry transient generation glitches.
 */
export class ModelInvalidJsonError extends ModelProviderError {
  readonly rawText: string;

  constructor(
    message: string,
    options: {
      readonly provider: LlmProviderName;
      readonly rawText: string;
    },
  ) {
    super(message, { provider: options.provider, retryable: true });
    this.name = 'ModelInvalidJsonError';
    this.rawText = options.rawText;
  }
}
