# Phase 2, Task 2.10 — GraphRAG Retrieval (`WITH RECURSIVE` Multi-Hop Traversal) & Cited Subgraph Answers

## Goal

Build Track 1 GraphRAG retrieval (`packages/db/src/repositories/kg-query-repository.ts` and `packages/rag/src/graph/graphrag-service.ts`) that matches question entities, traverses >= 2 hops across PostgreSQL `kg_edge` chains via cycle-safe `WITH RECURSIVE` queries, pairs graph facts with their underlying `kg_evidence` chunks, synthesizes cited answers, and returns the exact traversed subgraph.

---

## Files Created & Modified

| Package / Path     | File                                                      | Purpose                                                                                                                                  |
| :----------------- | :-------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| **`prompts/`**     | `graphrag-answer.md`                                      | Versioned (`1.0`) prompt combining multi-hop `{{graphFacts}}` and `[1]..[N]` supporting passages into cited JSON answers or refusals     |
| **`packages/db`**  | `src/repositories/kg-query-repository.ts`, `src/index.ts` | Implements `searchKgNodes()`, `findSeedNodesForQuestion()`, cycle-safe `traverseKgSubgraph()` (`WITH RECURSIVE`), and `getChunksByIds()` |
| **`packages/db`**  | `tests/kg-query-repository.test.ts`                       | Tests node search, alias + pgvector seed matching, `WITH RECURSIVE` cycle prevention, `includeLinkEdges` toggle, and chunk hydration     |
| **`packages/rag`** | `src/graph/graphrag-service.ts`, `src/index.ts`           | Implements `normalizeQuestionForEntityLookup()`, `formatGraphFacts()`, and `createGraphRagService()`                                     |
| **`packages/rag`** | `tests/graphrag-service.test.ts`                          | Tests 2-hop multi-site Q&A with subgraph return, `includeLinkEdges`, hallucinated `[N]` stripping, and refusals                          |

---

## GraphRAG Multi-Hop Traversal Diagram

```mermaid
flowchart LR
    Q["Multi-Hop Question"] --> Seeds["findSeedNodesForQuestion() (kg_alias + pgvector)"]
    Seeds --> Rec["traverseKgSubgraph() (PostgreSQL WITH RECURSIVE, depth >= 2, visited[])"]
    Rec --> Ev["Hydrate kg_evidence + getChunksByIds() + Hybrid Fallback"]
    Ev --> Facts["formatGraphFacts() (triple + [sourceIndex])"]
    Facts & Ev --> LLM["ModelProvider.chatJson(prompts/graphrag-answer.md)"]
    LLM --> Ver["verifyAndNormalizeCitations()"]
    Ver --> Out["Cited Answer + Verified URLs + Subgraph (nodes, edges, evidence)"]
```

---

## How It Works & Why Each Decision Was Made

### 1. How `WITH RECURSIVE` Traverses Multi-Hop Chains Safely in PostgreSQL

- **How:** `traverseKgSubgraph` starts at `seedNodeIds` (`depth = 0`, `visited = ARRAY[n.id]::bigint[]`), expands across `(e.src_id = t.node_id OR e.dst_id = t.node_id)` up to `maxDepth` (default `2`, up to `6`), and skips any neighbor already in `t.visited`.
- **Why:**
  - Undirected traversal lets a query starting at `Author(Jane Austen)` follow `Author -> WROTE -> Book` (hop 1) and then `Narrator -> NARRATED -> Book` (hop 2) even though `NARRATED` points _into_ `Book`.
  - Tracking `visited` array prevents infinite loops in cyclic `MENTIONS` or `LINKS_TO` subgraphs.
  - Filtering `e.type <> 'LINKS_TO'` when `includeLinkEdges: false` keeps our core GraphRAG vs. Bonus Link-Edges comparison clean.

### 2. Why Pair Graph Facts With Evidence Chunks (`getChunksByIds`)?

- **How:** Every traversed edge carries `kg_evidence` rows (`chunkId`, `sourceUrl`, `span`). `createGraphRagService` hydrates those exact chunks alongside hybrid retrieval fallback chunks, numbers them `[1]..[N]`, and passes both `{{graphFacts}}` and `{{context}}` to `prompts/graphrag-answer.md`.
- **Why:** Symbolic graph paths (`Jane Austen --WROTE--> Pride and Prejudice`) give the LLM the multi-hop bridge that vector search alone misses, while the underlying chunks supply full nuance and pass through the exact same `verifyAndNormalizeCitations()` guard as regular RAG.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check`: all passed
- `npm run test:coverage`: passed across all 43 test files (193 tests total, including 7 new GraphRAG traversal & Q&A tests) with 80%+ global coverage

---

## Try It Yourself

```bash
# Run only the GraphRAG SQL traversal and service unit tests
npx vitest run packages/db/tests/kg-query-repository.test.ts packages/rag/tests/graphrag-service.test.ts
```
