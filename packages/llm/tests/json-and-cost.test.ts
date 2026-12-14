import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  InMemoryUsageLedger,
  ModelInvalidJsonError,
  computeCostUsd,
  computeHostedEquivalentCostUsd,
  estimateTokens,
  extractJsonPayload,
  parseAndValidateJson,
} from '../src/index.js';

describe('json-parser', () => {
  const sampleSchema = z.object({
    title: z.string().min(1),
    count: z.number().int().positive(),
  });

  it('extracts raw JSON and markdown-fenced JSON cleanly', () => {
    expect(extractJsonPayload('{"title":"Dune","count":3}')).toBe('{"title":"Dune","count":3}');
    expect(extractJsonPayload('```json\n{"title":"Dune","count":3}\n```')).toBe(
      '{"title":"Dune","count":3}',
    );
    expect(extractJsonPayload('Here is the result:\n```\n{"title":"Dune","count":3}\n```')).toBe(
      '{"title":"Dune","count":3}',
    );
    expect(extractJsonPayload('Prefix text {"title":"Dune","count":3} trailing notes')).toBe(
      '{"title":"Dune","count":3}',
    );
  });

  it('validates parsed JSON against Zod schema and returns frozen data', () => {
    const parsed = parseAndValidateJson('```json\n{"title":"Pride","count":2}\n```', sampleSchema);
    expect(parsed).toEqual({ title: 'Pride', count: 2 });
  });

  it('throws ModelInvalidJsonError (retryable) on malformed JSON', () => {
    expect(() => parseAndValidateJson('{not valid json', sampleSchema)).toThrow(
      ModelInvalidJsonError,
    );
    try {
      parseAndValidateJson('{not valid json', sampleSchema);
    } catch (err) {
      expect(err).toBeInstanceOf(ModelInvalidJsonError);
      expect((err as ModelInvalidJsonError).retryable).toBe(true);
    }
  });

  it('throws ModelInvalidJsonError listing failing field path when Zod validation fails', () => {
    expect(() => parseAndValidateJson('{"title":"","count":-1}', sampleSchema)).toThrow(/title/);
    expect(() => parseAndValidateJson('{"title":"","count":-1}', sampleSchema)).toThrow(/count/);
  });
});

describe('cost & usage ledger', () => {
  it('estimates tokens conservatively from text length', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('abcde')).toBe(2);
  });

  it('computes $0 actual cost for ollama and accurate USD for openai models', () => {
    expect(
      computeCostUsd({
        provider: 'ollama',
        model: 'qwen2.5:7b',
        promptTokens: 1_000_000,
        completionTokens: 500_000,
      }),
    ).toBe(0);

    const chatCost = computeCostUsd({
      provider: 'openai',
      model: 'gpt-4o-mini',
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
    });
    expect(chatCost).toBeCloseTo(0.75, 6);

    const embedCost = computeCostUsd({
      provider: 'openai',
      model: 'text-embedding-3-small',
      promptTokens: 1_000_000,
      completionTokens: 0,
    });
    expect(embedCost).toBeCloseTo(0.02, 6);

    expect(
      computeCostUsd({
        provider: 'openai',
        model: 'custom-unknown-model',
        promptTokens: 1000,
        completionTokens: 1000,
      }),
    ).toBe(0);
  });

  it('computes hosted-equivalent reference cost for local models', () => {
    const embedEquiv = computeHostedEquivalentCostUsd({
      operation: 'embed',
      promptTokens: 1_000_000,
      completionTokens: 0,
    });
    expect(embedEquiv).toBeCloseTo(0.02, 6);

    const chatEquiv = computeHostedEquivalentCostUsd({
      operation: 'chat_json',
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
    });
    expect(chatEquiv).toBeCloseTo(0.75, 6);
  });

  it('records usage entries and summarizes totals immutably by operation and model', () => {
    const ledger = new InMemoryUsageLedger();
    ledger.record({
      provider: 'ollama',
      model: 'nomic-embed-text',
      operation: 'embed',
      promptTokens: 400,
      completionTokens: 0,
      estimatedCostUsd: 0,
      hostedEquivalentCostUsd: 0.000008,
      cached: false,
      latencyMs: 25,
    });
    ledger.record({
      provider: 'ollama',
      model: 'nomic-embed-text',
      operation: 'embed',
      promptTokens: 400,
      completionTokens: 0,
      estimatedCostUsd: 0,
      hostedEquivalentCostUsd: 0.000008,
      cached: true,
      latencyMs: 1,
    });
    ledger.record({
      provider: 'ollama',
      model: 'qwen2.5:7b',
      operation: 'chat_json',
      promptTokens: 1000,
      completionTokens: 200,
      estimatedCostUsd: 0,
      hostedEquivalentCostUsd: 0.00027,
      cached: false,
      latencyMs: 300,
    });

    const summary = ledger.summarize();
    expect(Object.isFrozen(summary)).toBe(true);
    expect(summary.totalCalls).toBe(3);
    expect(summary.cacheHits).toBe(1);
    expect(summary.cacheMisses).toBe(2);
    expect(summary.totalPromptTokens).toBe(1800);
    expect(summary.totalCompletionTokens).toBe(200);
    expect(summary.totalEstimatedCostUsd).toBe(0);
    expect(summary.totalHostedEquivalentCostUsd).toBeCloseTo(0.000286, 8);
    expect(summary.byOperation['embed']?.calls).toBe(2);
    expect(summary.byOperation['embed']?.cacheHits).toBe(1);
    expect(summary.byModel['qwen2.5:7b']?.calls).toBe(1);
  });
});
