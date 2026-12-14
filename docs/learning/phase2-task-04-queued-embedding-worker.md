# Phase 2, Task 2.4 — Queued Embedding & Indexing Worker Pipeline (BullMQ + Retries + DLQ)

## Goal

Decouple chunking and embedding generation from API requests and crawl HTTP latency by running all indexing asynchronously on BullMQ workers (`rag-index-jobs`), reusing Phase 1's custom backoff retries, stalled-job locks, PostgreSQL content-hash cache, and Dead-Letter Queue (`dlq_jobs`).

---

## Files Created & Modified

| Package / App        | File                                                               | Purpose                                                                                                                                                                                          |
| :------------------- | :----------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`packages/queue`** | `src/rag-index-queue.ts`, `src/index.ts`                           | Defines `RAG_INDEX_QUEUE_NAME` (`rag-index-jobs`), Zod-validated `RagIndexJobPayload`, deterministic `buildRagIndexJobId()`, and `enqueueRagIndexJob()`                                          |
| **`packages/queue`** | `tests/rag-index-queue.test.ts`                                    | Tests deterministic job IDs, custom backoff enqueueing, retry IDs, and Zod payload validation                                                                                                    |
| **`apps/worker`**    | `src/rag-index-processor.ts`                                       | Implements `processRagIndexJob()` (stale-version guard, removed-doc deactivation, structure-aware chunking, cached embedding, atomic `replaceDocumentChunks`) and `handleExhaustedRagIndexJob()` |
| **`apps/worker`**    | `src/job-processor.ts`                                             | Enqueues `rag-index-jobs` only on `created` / `updated` documents and deactivates chunks for vanished documents                                                                                  |
| **`apps/worker`**    | `src/index.ts`                                                     | Instantiates cached `ModelProvider` (`model_cache` + `model_usage_logs`) and starts the `rag-index-jobs` BullMQ `Worker` with graceful shutdown                                                  |
| **`apps/worker`**    | `package.json`, `Dockerfile`                                       | Wires `@scraper/llm` and `@scraper/rag` into the worker container build                                                                                                                          |
| **`apps/worker`**    | `tests/rag-index-processor.test.ts`, `tests/job-processor.test.ts` | Verifies happy path, cache hits on re-runs, stale/removed/missing guards, DLQ exhaustion, and crawl-to-index handoff                                                                             |

---

## Event-Driven Pipeline Diagram

```mermaid
flowchart LR
    Crawl["Crawl Worker (processCrawlJob)"] -->|created or updated| Q["BullMQ: rag-index-jobs"]
    Crawl -->|unchanged / 304| Skip["Skip Indexing (Zero LLM Work)"]
    Crawl -->|vanished docs| Deact["deactivateRemovedDocumentChunks()"]
    Q -->|Pop + Backoff Retries| Index["Index Worker (processRagIndexJob)"]
    Index --> Chunk["chunkDocument(profile)"]
    Chunk --> Cache{"model_cache hit?"}
    Cache -->|Hit| Reuse["Reuse 768-dim vector ($0, 0ms model)"]
    Cache -->|Miss| Model["Ollama / OpenAI embed() + store cache"]
    Reuse & Model --> PG["replaceDocumentChunks() (Atomic vN -> is_active)"]
    Q -->|Max Attempts Exhausted| DLQ["dlq_jobs ([rag-index:vN:profile])"]
```

---

## How It Works & Why Each Decision Was Made

### 1. Why Enqueue Indexing From Crawl Workers Instead of Re-Scanning All Documents?

- **How:** `processCrawlJob` checks `upsert.action`. Only when a page is `created` or `updated` does it enqueue a `RagIndexJobPayload` keyed to `(documentId, version, chunkProfile)`. Unchanged pages and `304 Not Modified` responses trigger zero indexing work.
- **Why:** Re-crawling 1,000 pages when only 3 changed produces only 3 `rag-index-jobs` jobs—keeping compute proportional to real content changes.

### 2. Race-Condition & Lifecycle Guards Inside `processRagIndexJob`

- **Missing Document (`skipped_missing`):** Safely exits if the document no longer exists.
- **Removed Document (`deactivated_removed`):** Immediately deactivates any lingering active chunks via `deactivateDocumentChunks(doc.id)`.
- **Stale Version (`skipped_stale_version`):** If a rapid re-crawl already bumped `doc.current_version > job.documentVersion`, the older job exits early instead of overwriting newer chunks.

### 3. Reusing Phase 1 Retries, `UnrecoverableError`, and DLQ

- **How:** `ragWorker` uses `createCustomBackoffStrategy()` with `lockDuration: 120_000` (giving local Ollama extra headroom for multi-chunk documents). Non-retryable `ModelProviderError` instances (`retryable === false`, e.g. bad dimension or 404 model name) throw BullMQ `UnrecoverableError` immediately; transient `503`/`ECONNREFUSED` errors retry with exponential backoff + jitter and move to `dlq_jobs` via `handleExhaustedRagIndexJob` if attempts exhaust.
- **Why:** Zero duplicate retry infrastructure—one unified DLQ and backoff policy across crawling and AI indexing.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all passed
- `npm run test:coverage` passed across all 31 test files (147 tests total) with 80%+ global coverage

---

## Try It Yourself

```bash
# Run only the queue and worker test suites
npx vitest run packages/queue/tests apps/worker/tests

# Typecheck queue and worker workspaces
npm run typecheck --workspace=@scraper/queue
npm run typecheck --workspace=@scraper/worker
```
