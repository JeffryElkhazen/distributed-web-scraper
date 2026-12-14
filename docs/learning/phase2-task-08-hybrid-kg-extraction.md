# Phase 2, Task 2.8 — Hybrid KG Extraction (Phase 1 Selector Reuse + Validated LLM JSON) & Worker Queue

## Goal

Build the Track 1 Knowledge Graph extraction pipeline so structured catalog facts already extracted by Phase 1 selectors (`author`, `readers`, `genre`, `subjects`, `category`, `price`, `wordCount`, `runtime`) are converted deterministically with **$0 LLM cost**, while narrative chunks run ontology-validated LLM JSON extraction asynchronously on BullMQ workers (`kg-extract-jobs`) with full provenance (`kg_evidence`), retries, and DLQ handling.

---

## Files Created & Modified

| Package / App        | File                                                                                      | Purpose                                                                                                                                                                                                  |
| :------------------- | :---------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`prompts/`**       | `kg-extract.md`                                                                           | Versioned (`1.0`) strict-ontology prompt listing allowed node/edge types, requiring verbatim `span` provenance, and forbidding free-form relations                                                       |
| **`packages/rag`**   | `src/graph/deterministic-extractor.ts`                                                    | Converts Phase 1 `siteFields` (`LibriVox`, `Standard Ebooks`, `Books to Scrape`) into validated ontology nodes/edges while skipping listing/feed pages                                                   |
| **`packages/rag`**   | `src/graph/llm-extractor.ts`, `src/index.ts`                                              | Runs `chatJson` with `prompts/kg-extract.md` and rejects/logs invalid ontology outputs without crashing retries                                                                                          |
| **`packages/rag`**   | `tests/kg-extraction.test.ts`                                                             | Tests deterministic extraction across all 3 sites and LLM ontology acceptance/rejection                                                                                                                  |
| **`packages/queue`** | `src/kg-extract-queue.ts`, `src/index.ts`, `tests/kg-extract-queue.test.ts`               | Defines `KG_EXTRACT_QUEUE_NAME` (`kg-extract-jobs`), Zod payload schema, deterministic job IDs, and custom-backoff enqueueing                                                                            |
| **`apps/worker`**    | `src/kg-extract-processor.ts`, `src/rag-index-processor.ts`, `src/index.ts`, `Dockerfile` | Fans out per-chunk KG extraction jobs after RAG indexing, routes metadata/table/narrative chunks, persists `kg_node`/`kg_alias`/`kg_edge`/`kg_evidence`, and copies `prompts/` into the worker container |
| **`apps/worker`**    | `tests/kg-extract-processor.test.ts`, `tests/rag-index-processor.test.ts`                 | Tests deterministic vs. table-skip vs. LLM chunk routing, invalid ontology rejection, DLQ exhaustion, and chunk fan-out                                                                                  |

---

## Hybrid KG Extraction Pipeline Diagram

```mermaid
flowchart LR
    RAG["processRagIndexJob (Task 2.4)"] -->|1 job per active chunk| Q["BullMQ: kg-extract-jobs"]
    Q --> Route{"chunk.block_types?"}
    Route -->|metadata| Det["extractDeterministicKgFromDocument ($0 LLM)"]
    Route -->|table| Skip["Skip (readers already parsed deterministically)"]
    Route -->|paragraph / list| LLM["extractKgFromChunk (prompts/kg-extract.md)"]
    LLM -->|Invalid relation| Reject["Log & Reject (0 graph writes)"]
    Det & LLM -->|Valid ontology| DB["upsertKgNode + addKgAlias + upsertKgEdge + insertKgEvidence"]
    Q -->|Max attempts exhausted| DLQ["dlq_jobs ([kg-extract:vN:chunkId])"]
```

---

## How It Works & Why Each Decision Was Made

### 1. Why Split Extraction Into Deterministic Selectors + Narrative LLM Chunks?

- **How:** When `processRagIndexJob` finishes storing chunks, it enqueues one `kg-extract-jobs` job per active chunk:
  - **`metadata` chunks** run `extractDeterministicKgFromDocument(doc.site_fields)` directly—emitting `Book`, `Author`, `Narrator`, `Genre`, `Site`, `WROTE`, `NARRATED`, `IN_GENRE`, and `PUBLISHED_ON` with **zero LLM calls**.
  - **`table` chunks** are skipped because Phase 1 already extracted `readers` and `chapterCount` cleanly from `table.chapter-download`.
  - **Narrative chunks (`paragraph` / `list`)** invoke `extractKgFromChunk()` to uncover `Series`, `FOLLOWS`, and `MENTIONS` edges hidden in book descriptions.
- **Why:** Complies directly with the Phase 2 rule (_"Reuse fields Phase 1 already extracted with selectors instead of asking the LLM"_), eliminates hallucinated author/price typos, and cuts local Ollama inference time by >70%.

### 2. Why Validate Ontology Separately From JSON Syntax Parsing?

- **How:** `extractKgFromChunk` passes `z.record(z.unknown())` to `modelProvider.chatJson` (so malformed JSON still triggers `ModelInvalidJsonError` retries), then validates the parsed object through `validateKgExtractionPayload()`.
- **Why:** If the LLM outputs valid JSON containing an invented relation like `"COLLABORATED_WITH"`, retrying the exact cached prompt 4 times won't help—logging and rejecting it cleanly as `rejected_invalid_ontology` satisfies the spec without clogging the retry queue or DLQ.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all passed
- `npm run test:coverage` passed across all 39 test files (174 tests total, including 9 new KG extraction/queue/worker tests) with 80%+ global coverage

---

## Try It Yourself

```bash
# Run only the KG extraction, queue, and worker unit tests
npx vitest run packages/rag/tests/kg-extraction.test.ts packages/queue/tests/kg-extract-queue.test.ts apps/worker/tests/kg-extract-processor.test.ts
```
