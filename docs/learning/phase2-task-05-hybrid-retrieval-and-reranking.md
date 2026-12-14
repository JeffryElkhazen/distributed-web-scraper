# Phase 2, Task 2.5 — Hybrid Retrieval (FTS + `pgvector` RRF) & Bonus Re-Ranking (+4 pts)

## Goal

Combine Phase 1's PostgreSQL Full-Text Search (`tsvector` + `GIN`) with semantic `pgvector` cosine similarity (`HNSW`) on active chunks using **Reciprocal Rank Fusion (RRF)** and optional `site` filtering, plus a toggleable second-stage **LLM Re-Ranker** (+4 pt bonus) so we can measure retrieval lift in Part B evaluation.

---

## Files Created & Modified

| Package / Path     | File                                                                                     | Purpose                                                                                                                                                                                                          |
| :----------------- | :--------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`prompts/`**     | `rerank.md`                                                                              | Versioned (`1.0`) prompt instructing the LLM to score candidate passages from `0.0` to `1.0` in strict JSON                                                                                                      |
| **`packages/db`**  | `src/repositories/chunk-search-repository.ts`, `src/index.ts`                            | Implements `searchChunksByKeyword()` (OR-relaxed `tsquery` + `ts_rank` + `ts_headline`) and `searchChunksByVector()` (`pgvector` `<=>` cosine similarity), both enforcing `is_active = TRUE` and `chunk_profile` |
| **`packages/db`**  | `tests/chunk-search-repository.test.ts`                                                  | Tests SQL predicates, blank-query short-circuiting, cosine scoring, and frozen outputs                                                                                                                           |
| **`packages/rag`** | `src/retrieval/types.ts`, `rrf.ts`, `reranker.ts`, `hybrid-retriever.ts`, `src/index.ts` | Implements `reciprocalRankFusion()`, `createLlmReranker()` (with safe RRF fallback), and `createHybridRetriever()`                                                                                               |
| **`packages/rag`** | `tests/hybrid-retrieval.test.ts`                                                         | Tests RRF math, dual-list promotion, LLM rerank scoring/fallback, and parallel hybrid search                                                                                                                     |

---

## Hybrid Retrieval + RRF + Re-Rank Pipeline

```mermaid
flowchart LR
    Q["User Query + Optional Site Filter"] --> Embed["modelProvider.embed(query)"]
    Q -->|OR-relaxed tsquery| KW["searchChunksByKeyword() (GIN FTS Top-20)"]
    Embed -->|cosine <=> HNSW| VEC["searchChunksByVector() (pgvector Top-20)"]
    KW & VEC --> RRF["reciprocalRankFusion (k = 60)"]
    RRF -->|rerank = false| Out1["Top-K Results"]
    RRF -->|rerank = true| Rerank["createLlmReranker() (prompts/rerank.md)"]
    Rerank -->|JSON scores or RRF fallback| Out2["Re-Ranked Top-K Results"]
```

---

## How It Works & Why Each Decision Was Made

### 1. Why Combine Keyword (FTS) and Vector Search Instead of Using Only One?

- **Keyword FTS (`searchChunksByKeyword`)** excels at **exact identifiers and proper nouns** (`UPC a897fe39b1053632`, `Karen Savage`, `CS 450`, exact book titles) that dense embeddings can blur together. We also relax `plainto_tsquery`'s `&` into `|` inside a safe SQL CTE so multi-word natural-language questions (_"How do two editions of Pride and Prejudice differ?"_) don't return zero hits if one stopword or rare word is missing on a page.
- **Vector Search (`searchChunksByVector`)** excels at **semantic meaning and paraphrases** (_"story about prejudice in Regency England"_ matching _"social classes and manners"_ even without exact keyword overlap).

### 2. Why Fuse Scores With Reciprocal Rank Fusion (`k = 60`)?

- **Problem:** PostgreSQL `ts_rank` scores (e.g., `0.05`–`0.8`) and `pgvector` cosine similarities (`0.65`–`0.95`) live on incompatible mathematical scales—averaging raw scores directly lets whichever scale has higher variance dominate.
- **Solution:** RRF depends **only on rank position** (`1 / (60 + rank_kw) + 1 / (60 + rank_vec)`). Any chunk appearing near the top of _both_ lists receives two reciprocal rank contributions and floats cleanly to the top.

### 3. How the Second-Stage Re-Ranker Works Safely (+4 Bonus)

- **How:** When `rerank: true`, RRF fetches `candidateLimit` (default `20`) candidates, renders `prompts/rerank.md`, asks `modelProvider.chatJson` to score each passage `0.0`–`1.0`, and re-sorts by `rerankScore DESC` before slicing to `topK` (default `5`).
- **Safety:** If the LLM returns malformed JSON or experiences a transient outage, `createLlmReranker` catches the error and falls back cleanly to the RRF order instead of failing the search request.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all passed
- `npm run test:coverage` passed across all 33 test files (153 tests total, including 6 new retrieval/SQL tests) with 80%+ global coverage

---

## Try It Yourself

```bash
# Run the hybrid retrieval and SQL chunk search unit tests
npx vitest run packages/db/tests/chunk-search-repository.test.ts packages/rag/tests/hybrid-retrieval.test.ts
```
