# Action Plan: Distributed Web Scraper — Phase 2 (RAG + GraphRAG)

> [!NOTE]
> **Plan Approved — All architectural decisions are locked in.** Implementation proceeds one micro-task at a time with a **How & Why** learning debrief after each task. We do not move to the next micro-task until you review and confirm.

---

## 1. Requirements Restatement

Phase 2 extends our Phase 1 **Books & Literature Catalogs** scraper (`books.toscrape.com`, `librivox.org`, `standardebooks.org`) into a **citation-backed RAG and GraphRAG question-answering system**.

### Core Constraints & Deliverables

- **Part A — RAG Core (25 pts + 4 Bonus):** Structure-aware chunking (preserving headings and never splitting HTML tables mid-row) with a comparison of two chunking settings, vector storage (`pgvector`), single-document versioned re-indexing, hybrid retrieval (Phase 1 FTS + vector via RRF) with site filter, grounded cited answers (removing uncited/non-retrieved claims), multi-source synthesis, and optional re-ranking (+4 bonus).
- **Part B — Evaluation (15 pts):** 30 checked questions in `eval/questions.json` (`10` single-fact, `6` multi-source, `8` multi-hop, `2` listing, `4` unanswerable) reporting per-category `Recall@5`, `Answer correctness` (with 10 hand-checked agreement), and `Refusals`.
- **Part C — Track 1: GraphRAG (30 pts + 4 Bonus):** Fixed ontology (`graph/ontology.md`) before coding, validated JSON extraction per chunk reusing Phase 1 selectors, provenance (`chunk`, `document_version`, `source_url`, `span`), entity resolution with `kg_alias` and 20 hand-checked merges, plain PostgreSQL graph tables (`kg_node`, `kg_alias`, `kg_edge`, `kg_evidence`) traversed via `WITH RECURSIVE`, versioned evidence pruning, graph retrieval returning cited subgraphs, RAG vs. GraphRAG comparison, and Phase 1 `page_links` edges (+4 bonus).
- **Engineering (5 pts):** All embedding and LLM work runs as queued BullMQ worker jobs (never inside API requests) reusing Phase 1 retries/backoff/DLQ, cached by content hash, behind one swappable model interface with total cost reported.
- **API & UI (10 pts):** `GET /search/hybrid`, `POST /ask` (with `mode: rag | graph`), `GET /graph/nodes/:id/neighbors?depth=`, Ask page with RAG/GraphRAG toggle & citations, and interactive Cytoscape.js Graph Explorer.
- **Report & Video (15 pts):** Updated architecture + sequence diagram, chunking comparison, models & alternatives + cost, ontology + merge-check results, per-category evaluation + 3 failure analyses, database dump, prompt templates, and <=10-minute demo video.

---

## 2. Confirmed Architecture & Decisions

| Component               | Selected Choice                                                                                                | Rejected Alternative (for Report)                     | Why We Chose It                                                                                                                                                                                               |
| :---------------------- | :------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Part C Track**        | **Track 1 — GraphRAG** _(up to 100 + 8 bonus pts)_                                                             | Track 2 — Structured Extraction _(max 85)_            | Enables true multi-hop reasoning across Books, Authors, Narrators, Genres, and Series using SQL `WITH RECURSIVE` over PostgreSQL.                                                                             |
| **LLM & Embeddings**    | **Local via Ollama** (`qwen2.5:7b` + `nomic-embed-text`, 768-dim) behind a swappable `ModelProvider` interface | OpenAI API (`gpt-4o-mini` + `text-embedding-3-small`) | Zero API cost, local privacy, reproducible runs; keeping all calls behind one `ModelProvider` interface allows swapping to OpenAI-compatible endpoints via env vars while tracking tokens, latency, and cost. |
| **Vector Store**        | **PostgreSQL 16 + `pgvector`** (`pgvector/pgvector:pg16`, HNSW cosine index)                                   | Qdrant (dedicated container)                          | Keeps documents, versions, FTS (`GIN`), vector embeddings (`HNSW`), and Knowledge Graph tables in one ACID database—enabling exact version filtering and hybrid RRF joins in SQL with zero sync drift.        |
| **Queue & Workers**     | **BullMQ (`rag-index-jobs` + `kg-extract-jobs`)** reusing Phase 1 retries, backoff & DLQ                       | Synchronous indexing inside API requests              | Keeps API requests non-blocking, scales across worker containers, and survives worker crashes/LLM timeouts cleanly.                                                                                           |
| **Bonuses**             | **Both Included (+8 pts):** Re-ranking (+4) + Phase 1 `page_links` as graph edges (+4)                         | Core only                                             | Both plug naturally into our retrieval and KG pipelines and provide clean before/after metrics for the evaluation report.                                                                                     |
| **Graph Visualization** | **Cytoscape.js** in `apps/web` (React + Vite)                                                                  | Raw SVG / D3 force layout                             | Purpose-built graph library with layouts, pan/zoom, node/edge click events, and clean TypeScript integration.                                                                                                 |

---

## 3. Phase 1 Gaps Identified & Fixed (Task 2.0)

1. **PostgreSQL lacked `pgvector`:** `docker-compose.yml` previously used `postgres:16-alpine`; upgraded to `pgvector/pgvector:pg16` with optional host or containerized Ollama connectivity.
2. **Standard Ebooks extraction noise & missing author fallback:** `/feeds` and `/downloads` collection pages were crawled as book documents, and book pages whose DOM lacked `.author` missed `siteFields.author` despite having it in `<meta name="author">` or `<title>`.
3. **LibriVox narrators not extracted deterministically:** `librivox.ts` extracted `chapterCount`, `author`, `runtime`, `language`, and `genre`, but skipped the `Reader` column in `table.chapter-download`; extracting unique `readers` deterministically eliminates unnecessary LLM calls during KG extraction.

---

## 4. Target Phase 2 Architecture

```mermaid
flowchart LR
    UI["Web UI (React + Vite + Cytoscape.js)"] -->|JWT| API["Fastify API (/search/hybrid, /ask, /graph/*)"]
    API -->|Hybrid FTS+Vector & WITH RECURSIVE| PG["PostgreSQL 16 + pgvector (Docs, Chunks, KG, Cache)"]
    API -->|Enqueue Re-index / KG Extract| Redis["Redis (BullMQ: crawl, rag-index, kg-extract)"]
    Redis <-->|Jobs + Retries + DLQ| Worker["Stateless Workers (Crawl + Embed + KG Extract)"]
    Worker -->|Idempotent Upserts & Pruning| PG
    Worker -->|Swappable ModelProvider| Ollama["Ollama (qwen2.5:7b + nomic-embed-text)"]
    API -->|Query Embed / Cited Answer / Rerank| Ollama
```

---

## 5. Learning-First Workflow (Same as Phase 1)

Every micro-task follows a strict **4-step gated loop**:

1. **Concept Kickoff:** Explain the problem and core RAG/GraphRAG engineering concept before writing code.
2. **TDD Implementation:** Write tests first (**RED**), implement clean immutable TypeScript + Zod code (**GREEN**), refine (**REFACTOR**), targeting **80%+ coverage**, with a clean conventional Git commit.
3. **Hands-On Verification:** Run `build`, `typecheck`, `lint`, `format:check`, `test:coverage`, and live Docker/API checks.
4. **"How & Why" Learning Debrief + Study Guide:** Save a study guide in `docs/learning/phase2-task-XX-*.md` covering **What changed**, **How it works**, **Why we chose this design**, and **Try it yourself**, then **STOP** until you confirm you are ready for the next micro-task.

---

## 6. Micro-Task Breakdown

### Foundation & Models

- [x] **Task 2.0 — Phase 1 Gap Fixes, Track Declaration & `pgvector` + Ollama Infra**
- [x] **Task 2.1 — Swappable Model Provider (`packages/llm`), Prompt Loader, Content-Hash Cache & Cost Ledger**

### Part A — RAG Core (25 pts + 4 Bonus)

- [x] **Task 2.2 — Structure-Aware Chunker & Two-Setting Profiles (`packages/rag`)**
- [x] **Task 2.3 — `pgvector` Schema Migration, Chunk Repository & Versioned Re-Indexing**
- [x] **Task 2.4 — Queued Embedding & Indexing Worker Pipeline (BullMQ + Retries + DLQ)**
- [x] **Task 2.5 — Hybrid Retrieval (FTS + `pgvector` RRF) & Bonus Re-Ranking (+4 pts)**
- [x] **Task 2.6 — Grounded Cited Answer Generator, Citation Verification & Multi-Source Refusals**

### Part C, Track 1 — GraphRAG (30 pts + 4 Bonus)

- [x] **Task 2.7 — Books & Literature Ontology (`graph/ontology.md`) & PostgreSQL Graph Schema**
- [x] **Task 2.8 — Hybrid KG Extraction (Phase 1 Selector Reuse + Validated LLM JSON) & Worker Queue**
- [x] **Task 2.9 — Entity Resolution, Alias Merging, Versioned Pruning & Bonus `page_links` Edges (+4 pts)**
- [x] **Task 2.10 — GraphRAG Retrieval (`WITH RECURSIVE` Multi-Hop Traversal) & Cited Subgraph Answers**

### API, UI, Evaluation & Final Deliverables

- [x] **Task 2.11 — Phase 2 REST API Endpoints & OpenAPI Docs (`apps/api`)**
- [x] **Task 2.12 — Phase 2 Web UI: Ask Page & Interactive Cytoscape.js Graph View (`apps/web`)**
- [x] **Task 2.13 — Part B Evaluation (30 Checked Questions), Comparisons, DB Dump, Report & Video Script**
