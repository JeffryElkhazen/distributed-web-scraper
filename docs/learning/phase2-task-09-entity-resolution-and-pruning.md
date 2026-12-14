# Phase 2, Task 2.9 — Entity Resolution, Alias Merging, Versioned Pruning & Bonus `page_links` Edges (+4 pts)

## Goal

Merge cross-site surface variations (`"Alexandre Dumas (1802 - 1870)"`, `"Prof. Alexandre Dumas"`, `"Dumas, Alexandre"`, `"A. Dumas"`) into canonical Knowledge Graph nodes while preserving raw names in `kg_alias`, audit merges in `kg_merge_audit` for the 20-merge hand-check, prune unsupported graph facts when documents update or disappear, and import Phase 1 `page_links` as bonus `LINKS_TO` edges.

---

## Files Created & Modified

| Package / App      | File                                                                        | Purpose                                                                                                                                                                                                         |
| :----------------- | :-------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`packages/rag`** | `src/graph/entity-resolver.ts`, `src/index.ts`                              | Two-tier entity resolution: Tier 1 `canonicalizeEntity()` across all 6 node types + Tier 2 `findCompatiblePersonMatch()`                                                                                        |
| **`packages/rag`** | `tests/entity-resolver.test.ts`                                             | Tests life-date/honorific/comma flipping, Book title normalization, Genre/Series synonyms, compatible initials, and false-merge guards                                                                          |
| **`packages/db`**  | `src/repositories/kg-maintenance-repository.ts`, `src/index.ts`             | Transactional `pruneStaleDocumentKgEvidence()`, `pruneRemovedDocumentKgEvidence()`, `findKgNodesByTypeAndSurname()`, `listKgMergeAudits()`, `markKgMergeAuditChecked()`, and bonus `importPageLinksAsKgEdges()` |
| **`packages/db`**  | `tests/kg-maintenance-repository.test.ts`                                   | Tests stale/removed pruning + rollback, surname lookup, merge audit listing/checking, and `LINKS_TO` import                                                                                                     |
| **`apps/worker`**  | `src/kg-extract-processor.ts`, `src/rag-index-processor.ts`, `src/index.ts` | Integrates Tier 1 + Tier 2 resolution + merge auditing into KG extraction and automatic evidence pruning on `v(N+1)` / `removed` updates                                                                        |
| **`apps/worker`**  | `tests/kg-extract-processor.test.ts`, `tests/rag-index-processor.test.ts`   | Verifies end-to-end Tier 1/2 merging, audit recording, and versioned/removed pruning                                                                                                                            |

---

## Entity Resolution & Versioned Pruning Flow

```mermaid
flowchart LR
    Raw["Raw Entity Mention (e.g. 'Dr. J. Austen' or 'Dumas, Alexandre')"] --> T1["Tier 1: canonicalizeEntity()"]
    T1 -->|Exact canonical key| Upsert["upsertKgNode() + addKgAlias()"]
    T1 -->|Person w/ surname| T2{"Tier 2: findCompatiblePersonMatch()?"}
    T2 -->|Unambiguous single match| Merge["Merge into existing key + recordKgMergeAudit()"]
    T2 -->|Ambiguous or conflicting name| Upsert
    DocUp["Document Advances to v(N+1) or Removed"] --> Prune["pruneStaleDocumentKgEvidence()"]
    Prune --> DelEv["DELETE old kg_evidence"] --> DelOrph["DELETE kg_edge & kg_node with 0 remaining evidence"]
```

---

## How It Works & Why Each Decision Was Made

### 1. Two-Tier Entity Resolution (Precision First, Auditable Heuristics Second)

- **Tier 1 (`canonicalizeEntity`):** Deterministically strips life dates (`(1802 - 1870)`), honorifics (`Prof.`, `Dr.`, `Sir`), flips `"Dumas, Alexandre"` -> `"Alexandre Dumas"`, strips LibriVox `(Version 4 Dramatic Reading)` and Standard Ebooks `", by ... - Free ebook download"` suffixes, and maps genre synonyms (`Sci-Fi` -> `Science Fiction`).
- **Tier 2 (`findCompatiblePersonMatch`):** Handles abbreviated initials (`"A. Dumas"` <-> `"Alexandre Dumas"`), ONLY merging when surname + first initial match **and** there is exactly one compatible candidate (refusing `"John Austen"` vs `"Jane Austen"` and refusing ambiguous `"J. Smith"` collisions).
- **Auditability:** Every merge where the surface form changed is logged to `kg_merge_audit` so 20+ merges can be inspected and marked `is_correct` in Part C evaluation.

### 2. Evidence-Driven Graph Garbage Collection

- **How:** When a document advances to `documentVersion > 1`, `pruneStaleDocumentKgEvidence` runs in a single PostgreSQL transaction:
  1. `DELETE FROM kg_evidence WHERE document_id = $1::uuid AND document_version < $2`
  2. `DELETE FROM kg_edge e WHERE NOT EXISTS (SELECT 1 FROM kg_evidence v WHERE v.edge_id = e.id)`
  3. `DELETE FROM kg_node n` when no `kg_evidence` or incident `kg_edge` remains.
- **Why:** If an edge (like `WROTE`) is still supported by another site's page, it survives; if a page drops a fact in `v4` and no other page supports it, the edge is cleanly removed.

### 3. Bonus: Importing Phase 1 `page_links` as `LINKS_TO` Edges (+4 pts)

- **How:** `importPageLinksAsKgEdges` joins `page_links` against active `documents` and their `Book` nodes in `kg_evidence`, creating `LINKS_TO` edges with provenance.
- **Why:** Gives our GraphRAG retriever (Task 2.10) a toggleable hyperlink layer so we can measure in Part B whether Phase 1 links improve Recall@5 and multi-hop correctness.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check`: all passed
- `npm run test:coverage`: passed across all 41 test files (186 tests total, including 11 new entity resolution & KG maintenance tests) with 80%+ global coverage

---

## Try It Yourself

```bash
# Run only the entity resolver, KG maintenance, and worker tests
npx vitest run packages/rag/tests/entity-resolver.test.ts packages/db/tests/kg-maintenance-repository.test.ts apps/worker/tests/kg-extract-processor.test.ts apps/worker/tests/rag-index-processor.test.ts
```
