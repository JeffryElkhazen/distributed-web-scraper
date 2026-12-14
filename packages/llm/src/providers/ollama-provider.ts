import { estimateTokens } from '../cost.js';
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

export interface OllamaProviderConfig {
  readonly baseUrl: string;
  readonly llmModel: string;
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;
  readonly timeoutMs: number;
  readonly fetchFn?: FetchLike | undefined;
}

interface OllamaEmbedResponse {
  readonly embeddings?: readonly (readonly number[])[];
  readonly prompt_eval_count?: number;
}

interface OllamaChatResponse {
  readonly message?: { readonly content?: string };
  readonly prompt_eval_count?: number;
  readonly eval_count?: number;
}

function serializePromptText(messages: readonly ChatMessage[]): string {
  return messages.map((m) => m.content).join('\n');
}

/**
 * Creates a ModelProvider backed by Ollama (`/api/embed` and `/api/chat`).
 */
export function createOllamaProvider(config: OllamaProviderConfig): ModelProvider {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const fetchFn: FetchLike = config.fetchFn ?? ((url, init) => fetch(url, init));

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
    const options: Record<string, number> = {};
    if (input.temperature !== undefined) {
      options['temperature'] = input.temperature;
    }
    if (input.maxTokens !== undefined) {
      options['num_predict'] = input.maxTokens;
    }

    const payload = await postJsonWithTimeout<OllamaChatResponse>({
      provider: 'ollama',
      url: `${baseUrl}/api/chat`,
      headers: {},
      body: {
        model: config.llmModel,
        messages: input.messages,
        stream: false,
        ...(input.jsonMode ? { format: 'json' } : {}),
        ...(Object.keys(options).length > 0 ? { options } : {}),
      },
      timeoutMs: config.timeoutMs,
      fetchFn,
    });

    const text = payload.message?.content ?? '';
    const promptTokens =
      payload.prompt_eval_count ?? estimateTokens(serializePromptText(input.messages));
    const completionTokens = payload.eval_count ?? estimateTokens(text);

    return {
      text,
      promptTokens,
      completionTokens,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  }

  return Object.freeze({
    name: 'ollama' as const,
    llmModel: config.llmModel,
    embeddingModel: config.embeddingModel,
    embeddingDimensions: config.embeddingDimensions,

    async embed(input: EmbedInput): Promise<EmbedResult> {
      const startedAt = Date.now();
      const payload = await postJsonWithTimeout<OllamaEmbedResponse>({
        provider: 'ollama',
        url: `${baseUrl}/api/embed`,
        headers: {},
        body: {
          model: config.embeddingModel,
          input: input.text,
        },
        timeoutMs: config.timeoutMs,
        fetchFn,
      });

      const firstVector = payload.embeddings?.[0];
      if (!firstVector || firstVector.length === 0) {
        throw new ModelProviderError('Ollama returned an empty embedding vector', {
          provider: 'ollama',
          retryable: true,
        });
      }

      if (firstVector.length !== config.embeddingDimensions) {
        throw new ModelProviderError(
          `Expected ${config.embeddingDimensions}-dim embedding from ${config.embeddingModel}, received ${firstVector.length}`,
          {
            provider: 'ollama',
            retryable: false,
          },
        );
      }

      const promptTokens = payload.prompt_eval_count ?? estimateTokens(input.text);
      return Object.freeze({
        provider: 'ollama' as const,
        model: config.embeddingModel,
        dimensions: firstVector.length,
        vector: Object.freeze([...firstVector]),
        usage: Object.freeze({
          promptTokens,
          completionTokens: 0,
          totalTokens: promptTokens,
        }),
        estimatedCostUsd: 0,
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

      return Object.freeze({
        provider: 'ollama' as const,
        model: config.llmModel,
        text: res.text,
        usage: Object.freeze({
          promptTokens: res.promptTokens,
          completionTokens: res.completionTokens,
          totalTokens: res.promptTokens + res.completionTokens,
        }),
        estimatedCostUsd: 0,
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

      const data = parseAndValidateJson(res.text, input.schema, 'ollama');
      return Object.freeze({
        provider: 'ollama' as const,
        model: config.llmModel,
        data,
        rawText: res.text,
        usage: Object.freeze({
          promptTokens: res.promptTokens,
          completionTokens: res.completionTokens,
          totalTokens: res.promptTokens + res.completionTokens,
        }),
        estimatedCostUsd: 0,
        cached: false,
        latencyMs: res.latencyMs,
      });
    },
  });
}
