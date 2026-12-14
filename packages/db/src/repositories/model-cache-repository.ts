import type {
  LlmProviderName,
  ModelCacheRecord,
  ModelCacheStore,
  ModelOperation,
  UsageLogEntry,
  UsageRecorder,
} from '@scraper/llm';
import type { QueryExecutor } from '../client.js';
import { formatPgVector, parsePgVector } from './chunk-repository.js';

interface ModelCacheDbRow {
  readonly cache_key: string;
  readonly provider: LlmProviderName;
  readonly model: string;
  readonly operation: ModelOperation;
  readonly prompt_version: string;
  readonly content_hash: string;
  readonly response_json: unknown;
  readonly embedding: string | readonly number[] | null;
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
}

export interface PersistedUsageBucket {
  readonly operation: ModelOperation;
  readonly model: string;
  readonly calls: number;
  readonly cacheHits: number;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly estimatedCostUsd: number;
  readonly hostedEquivalentCostUsd: number;
}

export interface PersistedUsageSummary {
  readonly totalCalls: number;
  readonly cacheHits: number;
  readonly cacheMisses: number;
  readonly totalPromptTokens: number;
  readonly totalCompletionTokens: number;
  readonly totalEstimatedCostUsd: number;
  readonly totalHostedEquivalentCostUsd: number;
  readonly byOperation: readonly PersistedUsageBucket[];
}

/**
 * PostgreSQL-backed ModelCacheStore ensuring unchanged chunks/prompts are never
 * re-embedded or re-extracted across worker restarts or container replicas.
 */
export function createPostgresModelCacheStore(db: QueryExecutor): ModelCacheStore {
  return Object.freeze({
    async get(cacheKey: string): Promise<ModelCacheRecord | null> {
      const result = await db.query<ModelCacheDbRow>(
        `UPDATE model_cache
         SET hit_count = hit_count + 1,
             last_hit_at = NOW()
         WHERE cache_key = $1
         RETURNING cache_key, provider, model, operation, prompt_version, content_hash,
                   response_json, embedding, prompt_tokens, completion_tokens`,
        [cacheKey],
      );

      const row = result.rows[0];
      if (!row) {
        return null;
      }

      const embedding = row.embedding !== null ? parsePgVector(row.embedding) : undefined;
      return Object.freeze({
        cacheKey: row.cache_key,
        provider: row.provider,
        model: row.model,
        operation: row.operation,
        promptVersion: row.prompt_version,
        contentHash: row.content_hash,
        ...(row.response_json !== null ? { responseJson: row.response_json } : {}),
        ...(embedding !== undefined ? { embedding } : {}),
        promptTokens: Number(row.prompt_tokens),
        completionTokens: Number(row.completion_tokens),
      });
    },

    async set(record: ModelCacheRecord): Promise<void> {
      const responseJson =
        record.responseJson !== undefined ? JSON.stringify(record.responseJson) : null;
      const embeddingLiteral = record.embedding ? formatPgVector(record.embedding) : null;

      await db.query(
        `INSERT INTO model_cache (
           cache_key, provider, model, operation, prompt_version, content_hash,
           response_json, embedding, prompt_tokens, completion_tokens
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::vector, $9, $10)
         ON CONFLICT (cache_key) DO UPDATE
         SET response_json = COALESCE(EXCLUDED.response_json, model_cache.response_json),
             embedding = COALESCE(EXCLUDED.embedding, model_cache.embedding),
             prompt_tokens = EXCLUDED.prompt_tokens,
             completion_tokens = EXCLUDED.completion_tokens,
             last_hit_at = NOW()`,
        [
          record.cacheKey,
          record.provider,
          record.model,
          record.operation,
          record.promptVersion,
          record.contentHash,
          responseJson,
          embeddingLiteral,
          record.promptTokens,
          record.completionTokens,
        ],
      );
    },
  });
}

/**
 * PostgreSQL-backed UsageRecorder persisting every model call into `model_usage_logs`.
 */
export function createPostgresUsageRecorder(db: QueryExecutor): UsageRecorder {
  return Object.freeze({
    async record(entry: UsageLogEntry): Promise<void> {
      await db.query(
        `INSERT INTO model_usage_logs (
           provider, model, operation, job_type,
           prompt_tokens, completion_tokens,
           estimated_cost_usd, hosted_equivalent_cost_usd,
           cached, latency_ms
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          entry.provider,
          entry.model,
          entry.operation,
          entry.jobType ?? 'general',
          entry.promptTokens,
          entry.completionTokens,
          entry.estimatedCostUsd,
          entry.hostedEquivalentCostUsd,
          entry.cached,
          entry.latencyMs,
        ],
      );
    },
  });
}

export async function getModelUsageSummary(db: QueryExecutor): Promise<PersistedUsageSummary> {
  const result = await db.query<{
    operation: ModelOperation;
    model: string;
    calls: string;
    cache_hits: string;
    prompt_tokens: string;
    completion_tokens: string;
    estimated_cost_usd: string;
    hosted_equivalent_cost_usd: string;
  }>(
    `SELECT operation,
            model,
            COUNT(*)::text AS calls,
            COUNT(*) FILTER (WHERE cached = TRUE)::text AS cache_hits,
            COALESCE(SUM(prompt_tokens), 0)::text AS prompt_tokens,
            COALESCE(SUM(completion_tokens), 0)::text AS completion_tokens,
            COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd,
            COALESCE(SUM(hosted_equivalent_cost_usd), 0)::text AS hosted_equivalent_cost_usd
     FROM model_usage_logs
     GROUP BY operation, model
     ORDER BY operation ASC, model ASC`,
  );

  let totalCalls = 0;
  let cacheHits = 0;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalEstimatedCostUsd = 0;
  let totalHostedEquivalentCostUsd = 0;

  const byOperation = result.rows.map((row) => {
    const calls = Number(row.calls);
    const hits = Number(row.cache_hits);
    const promptTokens = Number(row.prompt_tokens);
    const completionTokens = Number(row.completion_tokens);
    const estimatedCostUsd = Number(row.estimated_cost_usd);
    const hostedEquivalentCostUsd = Number(row.hosted_equivalent_cost_usd);

    totalCalls += calls;
    cacheHits += hits;
    totalPromptTokens += promptTokens;
    totalCompletionTokens += completionTokens;
    totalEstimatedCostUsd += estimatedCostUsd;
    totalHostedEquivalentCostUsd += hostedEquivalentCostUsd;

    return Object.freeze({
      operation: row.operation,
      model: row.model,
      calls,
      cacheHits: hits,
      promptTokens,
      completionTokens,
      estimatedCostUsd: Number(estimatedCostUsd.toFixed(8)),
      hostedEquivalentCostUsd: Number(hostedEquivalentCostUsd.toFixed(8)),
    });
  });

  return Object.freeze({
    totalCalls,
    cacheHits,
    cacheMisses: totalCalls - cacheHits,
    totalPromptTokens,
    totalCompletionTokens,
    totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(8)),
    totalHostedEquivalentCostUsd: Number(totalHostedEquivalentCostUsd.toFixed(8)),
    byOperation: Object.freeze(byOperation),
  });
}
