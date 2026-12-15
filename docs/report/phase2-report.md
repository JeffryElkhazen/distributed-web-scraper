# Distributed Web Scraper — Phase 2 Technical Report (RAG + GraphRAG)

**Theme:** Books & Literature Catalogs (`books.toscrape.com`, `librivox.org`, `standardebooks.org`)  
**Declared Track:** **Part C, Track 1 — GraphRAG** (plus both bonuses: **LLM Re-Ranking (+4 pts)** and **Phase 1 `page_links` Graph Edges (+4 pts)**)  
**Stack:** PostgreSQL 16 + `pgvector` (`HNSW` + `GIN` FTS) · BullMQ + Redis · Ollama (`qwen2.5:7b` + `nomic-embed-text`) behind swappable `ModelProvider` · Fastify + OpenAPI · React + Vite + Cytoscape.js

---

## 1. Track Declaration & Phase 2 Objectives

Phase 2 upgrades the Phase 1 distributed web scraper into a **citation-backed Retrieval-Augmented Generation (RAG) and Knowledge-Graph-backed GraphRAG** platform:

- **Part A — Hybrid RAG Core (+ Re-Ranking Bonus):** Structure-aware chunking across two chunking profiles (`compact` and `broad`), `pgvector` HNSW cosine storage with versioned re-indexing, hybrid keyword (`GIN`) + vector (`pgvector`) Reciprocal Rank Fusion (`RRF`), optional LLM candidate re-ranking, programmatic citation verification, multi-source diversity selection, and explicit refusals on insufficient evidence.
- **Part B — 30-Question Evaluation (`eval/questions.json`):** `10` single-fact, `6` multi-source, `8` multi-hop, `2` listing, and `4` unanswerable questions scored on `Recall@5`, `Answer correctness` (with 10 hand-checked agreement), and `Refusals`.
- **Part C — Track 1: GraphRAG (+ `page_links` Bonus):** Fixed Books & Literature ontology ([`graph/ontology.md`](../../graph/ontology.md)), hybrid deterministic selector + Zod-validated LLM extraction, two-tier entity resolution with `kg_alias` + `kg_merge_audit`, PostgreSQL `WITH RECURSIVE` multi-hop traversal over `kg_node`/`kg_edge`/`kg_evidence`, versioned evidence pruning, and interactive Cytoscape.js graph exploration.
- **Engineering Discipline:** All embedding and KG extraction runs asynchronously in BullMQ worker queues (`rag-index-jobs`, `kg-extract-jobs`), cached by SHA-256 content hash in PostgreSQL (`model_cache`), with token/latency/cost telemetry persisted in `model_usage_logs`.

---

## 2. Updated Architecture & Sequence Diagrams

### 2.1 Phase 2 System Architecture

```mermaid
flowchart LR
    UI["Web UI (React + Vite + Cytoscape.js :8080)"] -->|JWT /api/*| API["Fastify API (:3000): /search/hybrid, /ask, /graph/*, /index/*"]
    API -->|Hybrid FTS+Vector RRF & WITH RECURSIVE| PG["PostgreSQL 16 + pgvector (Docs, Chunks, KG, Model Cache & Cost Ledger)"]
    API -->|Enqueue Re-index| Redis["Redis 7 (BullMQ: crawl-jobs, rag-index-jobs, kg-extract-jobs)"]
    Redis <-->|Jobs, Retries, Backoff, DLQ| Worker["Stateless Workers (Crawl + Embed + KG Extract)"]
    Worker -->|Idempotent Upserts & Versioned Pruning| PG
    Worker -->|Swappable ModelProvider| LLM["Ollama (qwen2.5:7b + nomic-embed-text) / OpenAI-Compatible"]
    API -->|Query Embed, Cited QA, Rerank| LLM
```

### 2.2 Asynchronous Indexing, KG Extraction & GraphRAG Sequence

```mermaid
sequenceDiagram
    participant Admin as Admin / Crawl Worker
    participant Q as Redis / BullMQ
    participant W as Stateless Worker
    participant Cache as PostgreSQL model_cache
    participant LLM as Ollama (ModelProvider)
    participant DB as PostgreSQL (Chunks & KG)
    participant UI as Web UI (/ask)

    Admin->>Q: Enqueue rag-index-jobs (documentId, version, profile)
    W->>DB: Load cleaned content_blocks + site_fields
    W->>W: Structure-aware chunking (compact / broad)
    W->>Cache: Lookup SHA-256(provider, model, contentHash)
    alt Cache Miss
        W->>LLM: embed(nomic-embed-text, 768-dim)
        W->>Cache: Store embedding + log tokens/cost
    end
    W->>DB: BEGIN -> Deactivate old chunks -> Upsert new chunks -> COMMIT
    W->>Q: Enqueue kg-extract-jobs (documentId, version, chunkIds)
    W->>W: Deterministic Phase 1 selector mapping (WROTE, NARRATED, IN_GENRE, PUBLISHED_ON)
    W->>LLM: chatJson(kg-extract.md) for IN_SERIES / FOLLOWS / MENTIONS
    W->>DB: Two-tier entity resolution -> kg_node, kg_alias, kg_edge, kg_evidence, kg_merge_audit
    W->>DB: Prune stale kg_evidence (< current_version) + orphan edges/nodes
    UI->>API: POST /ask { mode: "graph", depth: 2 }
    API->>DB: findSeedNodes + WITH RECURSIVE traversal + hydrate chunks
    API->>LLM: chatJson(graphrag-answer.md)
    API->>API: verifyAndNormalizeCitations() (strip invalid citations or refuse)
    API-->>UI: Answer + Verified Citations + Traversed Subgraph
```

---

## 3. Structure-Aware Chunking, `pgvector` Indexing & Two-Setting Comparison

### 3.1 Structure-Aware Chunking Strategy (`packages/rag/src/chunking/`)

Unlike naive fixed-character splitting, the chunker consumes Phase 1's typed `content_blocks` (`heading`, `paragraph`, `list`, `table`):

1. **Heading Path Tracking:** Every emitted chunk retains its active `heading_path` (`text[]`), and sections prepend the heading breadcrumb so retrieval preserves section context.
2. **Table-Safe Splitting (`table-splitter.ts`):** HTML tables (such as LibriVox chapter/reader tables and Books to Scrape product metadata tables) are rendered in clean Markdown table syntax (`| Col | ... |`) and **never split mid-row**. Oversized tables split strictly on row boundaries while repeating the table header row in each continuation chunk.
3. **Versioned Re-Indexing (`chunk-repository.ts`):** Chunks are keyed by `(document_id, document_version, chunk_profile, chunk_index)`. Re-indexing a single updated document (`vN -> vN+1`) atomically marks prior-version chunks `is_active = FALSE` inside a transaction before inserting new chunks, preventing stale search leaks.

### 3.2 Two Chunking Profiles Compared

| Profile       | Target Tokens | Overlap Tokens | Design Tradeoff                                                                                                                           |
| :------------ | :-----------: | :------------: | :---------------------------------------------------------------------------------------------------------------------------------------- |
| **`compact`** |     `450`     |      `80`      | Tighter semantic specificity per vector; higher precision on single-fact lookups (`price`, `UPC`, `wordCount`), more chunks per document. |
| **`broad`**   |     `900`     |     `120`      | Larger surrounding context per chunk; preserves multi-row tables and multi-paragraph biographies together, fewer embeddings to store.     |

#### Chunking Comparison Results (30 Questions, `mode="rag"`, `rerank=false`)

> **Note:** Live execution cells below populate automatically in `eval/summary.md` when `npm run eval:phase2` runs against Docker PostgreSQL + Ollama.

| Metric                     |    `rag-compact` (450 / 80)     |     `rag-broad` (900 / 120)     | Delta (`broad - compact`) |
| :------------------------- | :-----------------------------: | :-----------------------------: | :-----------------------: |
| Active Chunks Stored       | _Pending `npm run eval:phase2`_ | _Pending `npm run eval:phase2`_ |             —             |
| Overall `Recall@5`         |       _Pending live run_        |       _Pending live run_        |             —             |
| `single_fact` Correctness  |       _Pending live run_        |       _Pending live run_        |             —             |
| `multi_source` Correctness |       _Pending live run_        |       _Pending live run_        |             —             |
| `listing` Correctness      |       _Pending live run_        |       _Pending live run_        |             —             |
| Avg Query Latency          |       _Pending live run_        |       _Pending live run_        |             —             |

---

## 4. Models, Swappable `ModelProvider`, Caching & Cost Ledger

### 4.1 Model Selection & Rejected Alternatives

| Role                                     | Selected Model / Store         | Rejected Alternative            | Rationale                                                                                                                                                       |
| :--------------------------------------- | :----------------------------- | :------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Chat / JSON Extraction / QA / Rerank** | **Ollama `qwen2.5:7b`**        | OpenAI `gpt-4o-mini`            | Zero marginal API cost, full local reproducibility, strong structured JSON adherence (`format: 'json'` + Zod repair retry).                                     |
| **Embeddings (768-dim)**                 | **Ollama `nomic-embed-text`**  | OpenAI `text-embedding-3-small` | 768-dimensional local embeddings with `pgvector` HNSW cosine index; swappable via `LLM_PROVIDER=openai` without changing retrieval code.                        |
| **Vector Store**                         | **PostgreSQL 16 + `pgvector`** | Qdrant (separate service)       | Keeps documents, versions, `GIN` FTS, `HNSW` vectors, and KG tables in one ACID database—enabling exact version filtering and SQL RRF joins with zero sync lag. |

### 4.2 Swappable `ModelProvider`, Cache & Cost Accounting (`packages/llm`)

- All LLM and embedding calls flow through a single `ModelProvider` interface (`createModelProviderFromEnv()` supporting `ollama` and `openai`).
- Every request passes through `createCachedModelProvider()`, computing `SHA-256(provider, model, operation, promptVersion, normalizedPayload)` against PostgreSQL `model_cache`. Re-running indexing on unchanged documents achieves near-100% cache hit rates without re-invoking Ollama.
- Every call (hit or miss) appends token counts, latency, local estimated USD (`$0.00` for Ollama), and **hosted-equivalent USD** (benchmarked at `gpt-4o-mini` + `text-embedding-3-small` rates) to `model_usage_logs` and surfaces live totals on `GET /index/stats`.

| Usage Metric                                                      | Observed Value                          |
| :---------------------------------------------------------------- | :-------------------------------------- |
| Total Model Calls (Embed + Chat)                                  | _Pending live run (`GET /index/stats`)_ |
| Cache Hit Rate                                                    | _Pending live run_                      |
| Total Prompt / Completion Tokens                                  | _Pending live run_                      |
| Local Estimated Cost (Ollama)                                     | `$0.0000`                               |
| Hosted-Equivalent Cost (`gpt-4o-mini` / `text-embedding-3-small`) | _Pending live run_                      |

---

## 5. Knowledge Graph Ontology, Hybrid Extraction & Entity Resolution

### 5.1 Fixed Ontology Summary ([`graph/ontology.md`](../../graph/ontology.md))

- **6 Node Types:** `Book`, `Author`, `Narrator`, `Genre`, `Series`, `Site` — enforced by Zod schemas and PostgreSQL `CHECK` constraints (`003_knowledge_graph.sql`).
- **8 Edge Types (7 Core + 1 Bonus):** `WROTE`, `NARRATED`, `IN_GENRE`, `IN_SERIES`, `FOLLOWS`, `MENTIONS`, `PUBLISHED_ON`, and bonus **`LINKS_TO`** (imported directly from Phase 1 `page_links`).
- **Provenance:** Every node and edge links to `kg_evidence (document_id, document_version, chunk_id, source_url, span)`. When a document updates to `vN+1` or is soft-removed, `kg-maintenance-repository.ts` prunes stale evidence (`document_version < current_version`) and deletes any resulting orphan edges/nodes.

### 5.2 Hybrid Extraction & Two-Tier Entity Resolution

1. **Deterministic Phase 1 Reuse (`deterministic-extractor.ts`):** Maps cleaned `site_fields` (`author`, `readers`, `genre`/`subjects`/`category`, `price`, `runtime`, `wordCount`) into `Book`, `Author`, `Narrator`, `Genre`, and `Site` nodes/edges with zero LLM calls.
2. **Validated LLM Extraction (`llm-extractor.ts` + `prompts/kg-extract.md`):** Runs per chunk to extract subtle `IN_SERIES`, `FOLLOWS`, and `MENTIONS` relations, rejecting any out-of-ontology type via Zod.
3. **Two-Tier Resolution & 20-Merge Audit (`entity-resolver.ts`):**
   - _Tier 1:_ NFKD normalization, stripping author life dates (`(1802 - 1870)`), honorifics (`Rev.`, `Dr.`), `"Last, First"` inversion, and LibriVox recording suffixes (`(Version 4 Dramatic Reading)`).
   - _Tier 2:_ Compatible-initial surname matching (`"H. G. Wells"` <-> `"Herbert George Wells"`) when sharing overlapping book/genre context. Every merge logs to `kg_merge_audit` for precision auditing (`npm run audit:merges` -> `eval/merge-audit.json`).

#### Entity-Resolution Merge Audit (20+ Hand-Checked Merges)

> Populate via `npm run audit:merges` after indexing completes.

| Rule Name                              |          Checked Count           | Correct | Precision |
| :------------------------------------- | :------------------------------: | :-----: | :-------: |
| Tier 1 Canonical Normalization         | _Pending `npm run audit:merges`_ |    —    |     —     |
| Tier 2 Compatible Initial / Cross-Site | _Pending `npm run audit:merges`_ |    —    |     —     |
| **Total (20+ Sample)**                 |       **Pending live run**       |    —    |     —     |

---

## 6. Part B Evaluation, Mode Comparisons & Failure Analyses

### 6.1 30-Question Evaluation Matrix ([`eval/questions.json`](../../eval/questions.json))

| Category       | Count | Focus                                                                          |
| :------------- | :---: | :----------------------------------------------------------------------------- |
| `single_fact`  | `10`  | Exact price, stock, UPC, runtime, chapter count, and word count lookups        |
| `multi_source` |  `6`  | Cross-catalog synthesis (`books-toscrape`, `librivox`, `standardebooks`)       |
| `multi_hop`    |  `8`  | 2–3 hop chains (`Author -> WROTE -> Book <- NARRATED <- Narrator`, co-authors) |
| `listing`      |  `2`  | Multi-item catalog aggregations with attributes                                |
| `unanswerable` |  `4`  | Missing books and cross-site availability traps expecting explicit refusal     |

### 6.2 Per-Category Evaluation Summary (RAG vs. GraphRAG vs. Re-Ranking)

> Run `npm run eval:phase2` to generate `eval/results.json` and `eval/summary.md`.

| Configuration                               |     `Recall@5`     | Answer Correctness | True Refusal Rate (4/4) | False Refusal Rate | Avg Latency |
| :------------------------------------------ | :----------------: | :----------------: | :---------------------: | :----------------: | :---------: |
| `rag-compact` (`rerank=false`)              | _Pending live run_ | _Pending live run_ |   _Pending live run_    | _Pending live run_ |  _Pending_  |
| `rag-broad` (`rerank=false`)                | _Pending live run_ | _Pending live run_ |   _Pending live run_    | _Pending live run_ |  _Pending_  |
| `rag-compact-rerank` (`+Bonus`)             | _Pending live run_ | _Pending live run_ |   _Pending live run_    | _Pending live run_ |  _Pending_  |
| `graphrag-compact` (`depth=2`, `+LINKS_TO`) | _Pending live run_ | _Pending live run_ |   _Pending live run_    | _Pending live run_ |  _Pending_  |

- **10-Question Human vs. Automated Agreement (`eval/hand-checks.json`):** _Pending live review after `npm run eval:phase2`._

### 6.3 Three Failure Analyses & Implemented Fixes

1. **Failure Mode 1 — Cross-Site Entity Fragmentation (`Author` & `Book` Name Variants)**
   - _Symptom:_ LibriVox appends birth/death dates (`"Mark Twain (1835 - 1910)"`, `"H. G. Wells (1866 - 1946)"`) and recording tags (`"(Version 4 Dramatic Reading)"`), while Standard Ebooks uses bare names (`"Mark Twain"`) and long SEO titles (`"The Adventures of Huckleberry Finn, by Mark Twain - Free ebook download..."`). Without canonicalization, GraphRAG splits one author or book into disconnected nodes across sites.
   - _Fix Implemented:_ `packages/rag/src/graph/entity-resolver.ts` strips parenthetical life dates, honorifics, Standard Ebooks suffixes, and LibriVox edition tags in Tier 1, preserves surface aliases in `kg_alias`, and resolves abbreviated initials via Tier 2 with `kg_merge_audit` logging.
2. **Failure Mode 2 — Standard Ebooks Collection Noise & Missing `.author` Metadata**
   - _Symptom:_ Phase 1 crawled `/feeds` and `/downloads` helper pages (`Download the H. G. Wells Collection`) alongside actual books, and some Standard Ebooks pages lacked `.author` in the DOM, leaving `site_fields.author` empty for deterministic KG extraction.
   - _Fix Implemented:_ Task 2.0 updated `packages/scraper/src/sites/standardebooks.ts` to filter out `/feeds` and `/downloads` pages and extract authors from `<meta name="author">` or `", by <Author>"` `<title>` fallbacks; `scripts/seed-from-export.ts` applies the same enrichment when seeding from `exports/sample-export.json`.
3. **Failure Mode 3 — Multi-Hop Context Dilution in Flat Top-K RAG**
   - _Symptom:_ For 2–3 hop queries such as _"Which narrators read chapters of Rudyard Kipling's 'The Power of the Dog' and also read in Christmas Carol Collection 2019 & 2016?"_ (`mh-04`) or _"Which two authors co-wrote 'The Inheritors' and what else did one of them write?"_ (`mh-08`), flat top-K vector search frequently ranks one prominent document highly while crowding out the secondary connecting documents.
   - _Fix Implemented:_ `GraphRagService` (`packages/rag/src/graph/graphrag-service.ts`) resolves question entities to `kg_node` seeds, runs a cycle-safe SQL `WITH RECURSIVE` traversal (`depth = 2..4`), hydrates the exact supporting chunks from `kg_evidence`, and supplies both structured graph paths (`formatGraphFacts`) and diverse passages (`selectDiverseContextChunks`) to `prompts/graphrag-answer.md`.

---

## 7. Prompt Templates, API/UI Summary & Database Dump

### 7.1 Versioned Prompt Templates (`prompts/`)

| File                                                             | Version | Purpose                                                                                  |
| :--------------------------------------------------------------- | :-----: | :--------------------------------------------------------------------------------------- |
| [`prompts/rag-answer.md`](../../prompts/rag-answer.md)           |  `v1`   | Grounded JSON QA with strict `[sourceIndex]` citations and refusal flag                  |
| [`prompts/graphrag-answer.md`](../../prompts/graphrag-answer.md) |  `v1`   | Multi-hop graph-path + supporting passage synthesis with citations                       |
| [`prompts/kg-extract.md`](../../prompts/kg-extract.md)           |  `v1`   | Fixed-ontology JSON extraction (`Book`, `Author`, `Narrator`, `Genre`, `Series`, `Site`) |
| [`prompts/rerank.md`](../../prompts/rerank.md)                   |  `v1`   | Bonus LLM candidate relevance scoring (`0..10`) for hybrid search                        |

### 7.2 Phase 2 REST API & Web UI

- **REST Endpoints (`apps/api/src/routes/phase2-routes.ts`, Swagger at `/docs`):**
  - `GET /search/hybrid` (`viewer`) — FTS + `pgvector` RRF search with `site`, `chunkProfile`, `topK`, and explicit `rerank` toggle
  - `POST /ask` (`viewer`) — Dispatches to `mode: "rag"` or `mode: "graph"` returning verified citations, refusals, and `subgraph`
  - `GET /graph/nodes` & `GET /graph/nodes/:id/neighbors?depth=` (`viewer`) — Node search and cycle-safe `WITH RECURSIVE` neighborhood traversal
  - `GET /index/stats` (`viewer`) & `POST /index/reindex` (`admin`, `202 Accepted`) — Telemetry, cost ledger, and async BullMQ re-indexing
- **Web UI (`apps/web`, `:8080`):**
  - **Ask Page (`AskView.tsx`):** RAG / GraphRAG toggle, site & chunk-profile filters, clickable `[N]` citation badges, refusal banner, and inline Cytoscape.js subgraph preview.
  - **Graph Explorer (`GraphExplorerView.tsx`):** Interactive Cytoscape.js canvas (`CoSE`, `Breadthfirst`, `Circle`, `Grid`), hop depth `1–4`, `LINKS_TO` edge toggle, neighbor expansion, and edge provenance span inspection linking straight to `DocumentView`.
  - **Search & Dashboard:** Hybrid FTS + Vector mode toggle in `SearchView.tsx` and live chunk/KG/cache/cost/queue telemetry + admin re-indexing in `DashboardView.tsx`.

### 7.3 Reproducible Database Dump

After indexing and evaluating in Docker, run:

```powershell
npm run dump:db
# Writes PostgreSQL schema + documents + chunks + pgvector embeddings + KG + model_cache/usage to exports/phase2-db-dump.sql
```
