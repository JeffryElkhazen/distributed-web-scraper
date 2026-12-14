# Phase 2, Task 2.3 — `pgvector` Schema Migration, Chunk Repository & Versioned Re-Indexing

## Goal

Extend PostgreSQL (`packages/db`) with `pgvector` (`004_rag_chunks_and_cache.sql`), store structure-aware document chunks with both `HNSW` vector indexes and `GIN` full-text indexes, implement atomic versioned re-indexing so old page versions immediately stop being retrieved, and persist `model_cache` and `model_usage_logs` across worker containers.

---

## Files Created & Modified

| Package / Path    | File                                                                                                 | Purpose                                                                                                                                                                                |
| :---------------- | :--------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`packages/db`** | `migrations/004_rag_chunks_and_cache.sql`                                                            | Enables `vector` extension; creates `document_chunks` (HNSW + GIN + partial active index), `model_cache`, and `model_usage_logs`                                                       |
| **`packages/db`** | `src/repositories/chunk-repository.ts`                                                               | `formatPgVector`, `parsePgVector`, transactional `replaceDocumentChunks`, `deactivateDocumentChunks`, `deactivateRemovedDocumentChunks`, `getActiveChunksForDocument`, `getChunkStats` |
| **`packages/db`** | `src/repositories/model-cache-repository.ts`                                                         | PostgreSQL implementations of `ModelCacheStore` (`createPostgresModelCacheStore`), `UsageRecorder` (`createPostgresUsageRecorder`), and `getModelUsageSummary`                         |
| **`packages/db`** | `src/index.ts`, `package.json`                                                                       | Adds `@scraper/llm` dependency and exports new chunk/cache repositories                                                                                                                |
| **`packages/db`** | `tests/migrations.test.ts`, `tests/chunk-repository.test.ts`, `tests/model-cache-repository.test.ts` | Unit tests for migration checks, vector literal validation, atomic chunk replacement/rollback, and cache/usage SQL                                                                     |
| **Dockerfiles**   | `apps/api/Dockerfile`, `apps/worker/Dockerfile`                                                      | Adds `packages/llm` to multi-stage build and runtime stages                                                                                                                            |

---

## ER & Indexing Schema Diagram

```mermaid
erDiagram
    documents ||--o{ document_chunks : has_versioned_chunks
    document_chunks {
        uuid id PK
        uuid document_id FK
        int document_version
        text chunk_profile
        int chunk_index
        vector_768 embedding "HNSW cosine index"
        tsvector search_vector "GIN FTS index"
        bool is_active "Partial index on TRUE"
    }
    model_cache {
        char_64 cache_key PK
        text operation
        text model
        text prompt_version
        jsonb response_json
        vector_768 embedding
        int hit_count
    }
    model_usage_logs {
        uuid id PK
        text operation
        text model
        int prompt_tokens
        int completion_tokens
        numeric estimated_cost_usd
        bool cached
    }
```

---

## How It Works & Why Each Decision Was Made

### 1. Why Store Both `embedding vector(768)` (`HNSW`) and `search_vector tsvector` (`GIN`) on `document_chunks`?

- **How:** Every chunk row carries its 768-dim `nomic-embed-text` embedding (indexed via `USING hnsw (embedding vector_cosine_ops)`) AND a generated `tsvector` weighting `title` (`A`) + `content_text` (`B`) (indexed via `USING GIN (search_vector)`).
- **Why:** Hybrid retrieval (Task 2.5) runs both exact keyword search and semantic vector search directly on the **chunk level** in PostgreSQL and fuses them with Reciprocal Rank Fusion (RRF), without needing a separate vector engine or duplicate sync pipeline.

### 2. How Atomic Versioned Re-Indexing Prevents Stale Chunks (`replaceDocumentChunks`)

- **How:** Inside one `BEGIN ... COMMIT` transaction:
  1. Mark older versions inactive: `UPDATE document_chunks SET is_active = FALSE WHERE document_id = $1 AND chunk_profile = $2 AND document_version <> $3 AND is_active = TRUE`.
  2. Idempotently upsert all chunks for the new `documentVersion` (`ON CONFLICT (document_id, document_version, chunk_profile, chunk_index) DO UPDATE ... SET is_active = TRUE`).
  3. Delete any leftover higher `chunk_index` rows if a re-run of the same version shrank in chunk count.
- **Why:** Guarantees _"when a page gets a new version, only that page is re-chunked and re-embedded, and its old chunks stop being retrieved"_. Because old rows stay marked `is_active = FALSE` rather than vanishing mid-flight, the transition is atomic and rollback-safe. Similarly, `deactivateRemovedDocumentChunks` turns off chunks if a page is soft-removed during an incremental crawl.

### 3. Why `chunk_profile` Is Part of the Unique Key

- **How:** `CONSTRAINT uq_document_chunks_doc_ver_profile_idx UNIQUE (document_id, document_version, chunk_profile, chunk_index)`.
- **Why:** Lets us index the corpus under both `compact` and `broad` profiles side by side in the same database so Part B evaluation can compare them cleanly without wiping the index between runs.

### 4. Persistent Content-Hash Cache (`createPostgresModelCacheStore`)

- **How:** `get(cacheKey)` performs an atomic `UPDATE model_cache SET hit_count = hit_count + 1, last_hit_at = NOW() WHERE cache_key = $1 RETURNING ...`.
- **Why:** Shares cached embeddings and JSON extractions across **all** scaled worker containers (`docker compose up --scale worker=4`) and across container restarts, while recording exact cache hit counts.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all passed
- `npm run test:coverage` passed across all 29 test files (140 tests total, including 7 new `@scraper/db` tests) with 80%+ global coverage

---

## Try It Yourself

```bash
# Run only the @scraper/db unit tests (migrations, chunk repository, cache repository)
npx vitest run packages/db/tests

# Inspect the new pgvector SQL migration
Get-Content packages/db/migrations/004_rag_chunks_and_cache.sql
```
