# Phase 2, Task 2.7 — Books & Literature Ontology (`graph/ontology.md`) & PostgreSQL Graph Schema

## Goal

Define a strict, fixed **Books & Literature** ontology (`graph/ontology.md`) **before writing extraction code**, enforce its node/edge type rules at runtime via Zod (`packages/rag/src/graph/ontology.ts`), and create the plain PostgreSQL Knowledge Graph schema (`005_knowledge_graph.sql`) and base repository (`packages/db/src/repositories/kg-repository.ts`).

---

## Files Created & Modified

| Package / Path     | File                                                      | Purpose                                                                                                                                                         |
| :----------------- | :-------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`graph/`**       | `ontology.md`                                             | Canonical Track 1 ontology: 6 node types, 8 edge types (`7` core + `1` bonus `LINKS_TO`), identity rules, Tier 1/2 entity resolution, and provenance guarantees |
| **`packages/db`**  | `migrations/005_knowledge_graph.sql`                      | Creates `kg_node`, `kg_alias`, `kg_edge`, `kg_evidence` (strict XOR provenance), and `kg_merge_audit` with `CHECK` constraints & HNSW/edge indexes              |
| **`packages/db`**  | `src/repositories/kg-repository.ts`, `src/index.ts`       | Implements `upsertKgNode`, `addKgAlias`, `upsertKgEdge`, `insertKgEvidence`, `recordKgMergeAudit`, and `getKgStats`                                             |
| **`packages/db`**  | `tests/migrations.test.ts`, `tests/kg-repository.test.ts` | Tests schema migration, `ON CONFLICT` upserts, XOR `kg_evidence` guard, and KG stats                                                                            |
| **`packages/rag`** | `src/graph/ontology.ts`, `src/index.ts`                   | Enforces fixed node/edge enums and `(edgeType, from.type, to.type)` rules via `validateKgExtractionPayload()`                                                   |
| **`packages/rag`** | `tests/ontology.test.ts`                                  | Tests ontology size, directional edge pair constraints, and rejection of free-form relation names                                                               |

---

## Books & Literature Ontology Diagram

```mermaid
flowchart LR
    Author -->|WROTE| Book
    Narrator -->|NARRATED| Book
    Book -->|IN_GENRE| Genre
    Book -->|IN_SERIES| Series
    Book -->|PUBLISHED_ON| Site
    Book -->|FOLLOWS / MENTIONS / LINKS_TO| Book
    Book -->|MENTIONS| Author
```

---

## How It Works & Why Each Decision Was Made

### 1. Why Define a Fixed Ontology Before Coding?

- **Problem:** If an LLM invents free-form relations (`"WROTE_BY"`, `"AUTHORED"`, `"CREATED"`, `"PENNED"`), multi-hop SQL queries break because edges don't share consistent labels or directions.
- **Solution:** Locking **6 node types** (`Book`, `Author`, `Narrator`, `Genre`, `Series`, `Site`) and **8 edge types** (`WROTE`, `NARRATED`, `IN_GENRE`, `IN_SERIES`, `FOLLOWS`, `MENTIONS`, `PUBLISHED_ON`, `LINKS_TO`) in both Zod (`validateKgExtractionPayload`) and PostgreSQL `CHECK` constraints ensures every extracted triple fits our `WITH RECURSIVE` traversal queries.

### 2. Why Plain PostgreSQL Tables (`kg_node`, `kg_edge`, `kg_evidence`) Instead of Neo4j?

- **How:** `kg_node` and `kg_edge` store nodes and directed edges with `ON CONFLICT` uniqueness, while `kg_evidence` records provenance (`document_id`, `document_version`, `chunk_id`, `source_url`, `span`) enforcing `CHECK ((node_id IS NULL) <> (edge_id IS NULL))`.
- **Why:** Reuses our single PostgreSQL + `pgvector` database—allowing `kg_node.embedding` cosine matching, `kg_edge` recursive CTEs (`WITH RECURSIVE`), and Phase 1 `documents`/`document_chunks` joins in one ACID transaction.

### 3. Why Separate `kg_evidence` From `kg_edge`?

- **How:** `kg_edge` has `UNIQUE (type, src_id, dst_id, props)` so `"Jane Austen WROTE Pride and Prejudice"` exists **once** in the graph even if mentioned on both LibriVox and Standard Ebooks—while `kg_evidence` stores **one row per supporting source/version/span**.
- **Why:** Makes versioned updates lossless (Task 2.9): deleting `kg_evidence` for an old page version automatically preserves edges still supported by other pages and cleanly removes edges with zero remaining evidence.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all passed
- `npm run test:coverage` passed across all 36 test files (165 tests total, including 6 new ontology & KG repository tests) with 80%+ global coverage

---

## Try It Yourself

```bash
# Run the ontology contract and KG repository tests
npx vitest run packages/rag/tests/ontology.test.ts packages/db/tests/kg-repository.test.ts packages/db/tests/migrations.test.ts

# Read the full ontology specification
Get-Content graph/ontology.md
```
