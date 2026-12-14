import { computeCostUsd, estimateTokens } from '../cost.js';
import { parseAndValidateJson } from '../json-parser.js';
import {
  ModelProviderError,
  type ChatJsonInput,
  type ChatJsonResult,
  type ChatMessage,
  type ChatTextInput,
  type ChatTextResult,
  type EmbedInput,
  type EmbedResult,
  type FetchLike,
  type ModelProvider,
} from '../types.js';
import { postJsonWithTimeout } from './http-helper.js';

export interface OpenAiProviderConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly llmModel: string;
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;
  readonly timeoutMs: number;
  readonly fetchFn?: FetchLike | undefined;
}

interface OpenAiEmbedResponse {
  readonly data?: readonly { readonly embedding?: readonly number[] }[];
  readonly usage?: { readonly prompt_tokens?: number; readonly total_tokens?: number };
}

interface OpenAiChatResponse {
  readonly choices?: readonly { readonly message?: { readonly content?: string } }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly total_tokens?: number;
  };
}

function serializePromptText(messages: readonly ChatMessage[]): string {
  return messages.map((m) => m.content).join('\n');
}

/**
 * Creates a ModelProvider backed by an OpenAI-compatible REST API (`/embeddings` and `/chat/completions`).
 */
export function createOpenAiProvider(config: OpenAiProviderConfig): ModelProvider {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const fetchFn: FetchLike = config.fetchFn ?? ((url, init) => fetch(url, init));
  const authHeaders = { authorization: `Bearer ${config.apiKey}` };

  async function callChat(input: {
    readonly messages: readonly ChatMessage[];
    readonly temperature?: number | undefined;
    readonly maxTokens?: number | undefined;
    readonly jsonMode: boolean;
  }): Promise<{
    readonly text: string;
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly latencyMs: number;
  }> {
    const startedAt = Date.now();
    const payload = await postJsonWithTimeout<OpenAiChatResponse>({
      provider: 'openai',
      url: `${baseUrl}/chat/completions`,
      headers: authHeaders,
      body: {
        model: config.llmModel,
        messages: input.messages,
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
        ...(input.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      },
      timeoutMs: config.timeoutMs,
      fetchFn,
      redactSecret: config.apiKey,
    });

    const text = payload.choices?.[0]?.message?.content ?? '';
    const promptTokens =
      payload.usage?.prompt_tokens ?? estimateTokens(serializePromptText(input.messages));
    const completionTokens = payload.usage?.completion_tokens ?? estimateTokens(text);

    return {
      text,
      promptTokens,
      completionTokens,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }

  return Object.freeze({
    name: 'openai' as const,
    llmModel: config.llmModel,
    embeddingModel: config.embeddingModel,
    embeddingDimensions: config.embeddingDimensions,

    async embed(input: EmbedInput): Promise<EmbedResult> {
      const startedAt = Date.now();
      const payload = await postJsonWithTimeout<OpenAiEmbedResponse>({
        provider: 'openai',
        url: `${baseUrl}/embeddings`,
        headers: authHeaders,
        body: {
          model: config.embeddingModel,
          input: input.text,
        },
        timeoutMs: config.timeoutMs,
        fetchFn,
        redactSecret: config.apiKey,
      });

      const vector = payload.data?.[0]?.embedding;
      if (!vector || vector.length === 0) {
        throw new ModelProviderError('OpenAI returned an empty embedding vector', {
          provider: 'openai',
          retryable: true,
        });
      }

      if (vector.length !== config.embeddingDimensions) {
        throw new ModelProviderError(
          `Expected ${config.embeddingDimensions}-dim embedding from ${config.embeddingModel}, received ${vector.length}`,
          {
            provider: 'openai',
            retryable: false,
          },
        );
      }

      const promptTokens = payload.usage?.prompt_tokens ?? estimateTokens(input.text);
      const estimatedCostUsd = computeCostUsd({
        provider: 'openai',
        model: config.embeddingModel,
        promptTokens,
        completionTokens: 0,
      });

      return Object.freeze({
        provider: 'openai' as const,
        model: config.embeddingModel,
        dimensions: vector.length,
        vector: Object.freeze([...vector]),
        usage: Object.freeze({
          promptTokens,
          completionTokens: 0,
          totalTokens: promptTokens,
        }),
        estimatedCostUsd,
        cached: false,
        latencyMs: Math.max(0, Date.now() - startedAt),
      });
    },

    async chatText(input: ChatTextInput): Promise<ChatTextResult> {
      const res = await callChat({
        messages: input.messages,
        temperature: input.temperature,
        maxTokens: input.maxTokens,
        jsonMode: false,
      });

      const estimatedCostUsd = computeCostUsd({
        provider: 'openai',
        model: config.llmModel,
        promptTokens: res.promptTokens,
        completionTokens: res.completionTokens,
      });

      return Object.freeze({
        provider: 'openai' as const,
        model: config.llmModel,
        text: res.text,
        usage: Object.freeze({
          promptTokens: res.promptTokens,
          completionTokens: res.completionTokens,
          totalTokens: res.promptTokens + res.completionTokens,
        }),
        estimatedCostUsd,
        cached: false,
        latencyMs: res.latencyMs,
      });
    },

    async chatJson<T>(input: ChatJsonInput<T>): Promise<ChatJsonResult<T>> {
      const res = await callChat({
        messages: input.messages,
        temperature: input.temperature ?? 0,
        maxTokens: input.maxTokens,
        jsonMode: true,
      });

      const data = parseAndValidateJson(res.text, input.schema, 'openai');
      const estimatedCostUsd = computeCostUsd({
        provider: 'openai',
        model: config.llmModel,
        promptTokens: res.promptTokens,
        completionTokens: res.completionTokens,
      });

      return Object.freeze({
        provider: 'openai' as const,
        model: config.llmModel,
        data,
        rawText: res.text,
        usage: Object.freeze({
          promptTokens: res.promptTokens,
          completionTokens: res.completionTokens,
          totalTokens: res.promptTokens + res.completionTokens,
        }),
        estimatedCostUsd,
        cached: false,
        latencyMs: res.latencyMs,
      });
    },
  });
}
