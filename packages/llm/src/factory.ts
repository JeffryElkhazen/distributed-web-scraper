import { createOllamaProvider } from './providers/ollama-provider.js';
import { createOpenAiProvider } from './providers/openai-provider.js';
import type { FetchLike, LlmProviderName, ModelProvider } from './types.js';

export interface ModelProviderFactoryConfig {
  readonly provider: LlmProviderName;
  readonly ollamaBaseUrl?: string | undefined;
  readonly openaiBaseUrl?: string | undefined;
  readonly openaiApiKey?: string | undefined;
  readonly llmModel: string;
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;
  readonly timeoutMs: number;
  readonly fetchFn?: FetchLike | undefined;
}

/**
 * Instantiates the configured ModelProvider (`ollama` or `openai`) behind one uniform interface.
 */
export function createModelProvider(config: ModelProviderFactoryConfig): ModelProvider {
  if (config.provider === 'openai') {
    if (!config.openaiApiKey || config.openaiApiKey.trim() === '') {
      throw new Error('openaiApiKey is required when provider is "openai"');
    }
    return createOpenAiProvider({
      baseUrl: config.openaiBaseUrl ?? 'https://api.openai.com/v1',
      apiKey: config.openaiApiKey,
      llmModel: config.llmModel,
      embeddingModel: config.embeddingModel,
      embeddingDimensions: config.embeddingDimensions,
      timeoutMs: config.timeoutMs,
      fetchFn: config.fetchFn,
    });
  }

  return createOllamaProvider({
    baseUrl: config.ollamaBaseUrl ?? 'http://localhost:11434',
    llmModel: config.llmModel,
    embeddingModel: config.embeddingModel,
    embeddingDimensions: config.embeddingDimensions,
    timeoutMs: config.timeoutMs,
    fetchFn: config.fetchFn,
  });
}
