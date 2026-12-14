import { describe, expect, it, vi } from 'vitest';
import type { QueryExecutor, QueryResult } from '../src/client.js';
import {
  createPostgresModelCacheStore,
  createPostgresUsageRecorder,
  getModelUsageSummary,
} from '../src/index.js';

function createExecutor(handler: (sql: string, params?: readonly unknown[]) => QueryResult): {
  db: QueryExecutor;
  queries: { sql: string; params?: readonly unknown[] }[];
} {
  const queries: { sql: string; params?: readonly unknown[] }[] = [];
  const db: QueryExecutor = {
    query: vi.fn(async <T>(sql: string, params?: readonly unknown[]) => {
      queries.push({ sql, params });
      return handler(sql, params) as QueryResult<T>;
    }),
  };
  return { db, queries };
}

describe('model-cache-repository', () => {
  it('reads cache hits, increments hit_count, parses pgvector embedding, and handles misses', async () => {
    const key = 'a'.repeat(64);
    const { db, queries } = createExecutor((sql, params) => {
      if (sql.includes('UPDATE model_cache') && params?.[0] === key) {
        return {
          rows: [
            {
              cache_key: key,
              provider: 'ollama',
              model: 'nomic-embed-text',
              operation: 'embed',
              prompt_version: 'embed-v1',
              content_hash: 'b'.repeat(64),
              response_json: null,
              embedding: '[0.1,0.2,0.3]',
              prompt_tokens: 15,
              completion_tokens: 0,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const store = createPostgresModelCacheStore(db);
    const hit = await store.get(key);
    expect(hit).not.toBeNull();
    expect(hit?.embedding).toEqual([0.1, 0.2, 0.3]);
    expect(hit?.responseJson).toBeUndefined();
    expect(hit?.promptTokens).toBe(15);
    expect(queries[0]?.sql).toContain('hit_count = hit_count + 1');

    const miss = await store.get('c'.repeat(64));
    expect(miss).toBeNull();
  });

  it('upserts embedding and JSON/text cache records with ON CONFLICT', async () => {
    const { db, queries } = createExecutor(() => ({ rows: [], rowCount: 1 }));
    const store = createPostgresModelCacheStore(db);

    await store.set({
      cacheKey: '1'.repeat(64),
      provider: 'ollama',
      model: 'nomic-embed-text',
      operation: 'embed',
      promptVersion: 'embed-v1',
      contentHash: '2'.repeat(64),
      embedding: [0.5, 0.6],
      promptTokens: 10,
      completionTokens: 0,
    });

    await store.set({
      cacheKey: '3'.repeat(64),
      provider: 'ollama',
      model: 'qwen2.5:7b',
      operation: 'chat_json',
      promptVersion: '1.0',
      contentHash: '4'.repeat(64),
      responseJson: '{"ok":true}',
      promptTokens: 25,
      completionTokens: 8,
    });

    expect(queries).toHaveLength(2);
    expect(queries[0]?.sql).toContain('ON CONFLICT (cache_key) DO UPDATE');
    expect(queries[0]?.params?.[6]).toBeNull();
    expect(queries[0]?.params?.[7]).toBe('[0.5,0.6]');
    expect(queries[1]?.params?.[6]).toBe(JSON.stringify('{"ok":true}'));
    expect(queries[1]?.params?.[7]).toBeNull();
  });

  it('records usage logs and summarizes totals by operation and model', async () => {
    const { db, queries } = createExecutor((sql) => {
      if (sql.includes('GROUP BY operation, model')) {
        return {
          rows: [
            {
              operation: 'embed',
              model: 'nomic-embed-text',
              calls: '10',
              cache_hits: '4',
              prompt_tokens: '1200',
              completion_tokens: '0',
              estimated_cost_usd: '0',
              hosted_equivalent_cost_usd: '0.00002400',
            },
            {
              operation: 'chat_json',
              model: 'qwen2.5:7b',
              calls: '5',
              cache_hits: '1',
              prompt_tokens: '2500',
              completion_tokens: '300',
              estimated_cost_usd: '0',
              hosted_equivalent_cost_usd: '0.00055500',
            },
          ],
          rowCount: 2,
        };
      }
      return { rows: [], rowCount: 1 };
    });

    const recorder = createPostgresUsageRecorder(db);
    await recorder.record({
      provider: 'ollama',
      model: 'qwen2.5:7b',
      operation: 'chat_json',
      promptTokens: 500,
      completionTokens: 60,
      estimatedCostUsd: 0,
      hostedEquivalentCostUsd: 0.000111,
      cached: false,
      latencyMs: 240,
      jobType: 'kg-extract',
    });

    expect(queries[0]?.sql).toContain('INSERT INTO model_usage_logs');
    expect(queries[0]?.params).toContain('kg-extract');

    const summary = await getModelUsageSummary(db);
    expect(Object.isFrozen(summary)).toBe(true);
    expect(summary.totalCalls).toBe(15);
    expect(summary.cacheHits).toBe(5);
    expect(summary.cacheMisses).toBe(10);
    expect(summary.totalPromptTokens).toBe(3700);
    expect(summary.totalCompletionTokens).toBe(300);
    expect(summary.totalEstimatedCostUsd).toBe(0);
    expect(summary.totalHostedEquivalentCostUsd).toBeCloseTo(0.000579, 8);
    expect(summary.byOperation).toHaveLength(2);
  });
});
