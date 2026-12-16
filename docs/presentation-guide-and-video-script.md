# Distributed Web Scraper (Phase 1 + Phase 2): Complete Presentation Guide & Demo Video Script

Use this guide to review the entire **UI**, **backend architecture**, **likely Q&A questions**, and a **word-for-word `<= 10 minute` demo video script** before presenting or recording.

---

## Part 1 — 60-Second Elevator Pitch & High-Level Architecture

### What to Say First (The Big Picture)

> "This project is a **distributed, versioned web scraping and citation-backed Question-Answering platform** focused on **Books & Literature Catalogs** (`books.toscrape.com`, `librivox.org`, `standardebooks.org`, plus a local mutable `test-server` for fault-tolerance and re-indexing demos).
>
> **Phase 1** built the fault-tolerant distributed crawler using **Redis + BullMQ**, Playwright/Cheerio scrapers, robots/rate-limiting politeness, dead-letter queues, versioned document storage in **PostgreSQL**, full-text search, and a React dashboard.
>
> **Phase 2** upgrades those cleaned, versioned documents into a **Hybrid RAG + Knowledge-Graph-backed GraphRAG** system (**Track 1**, plus both bonuses: **LLM Re-ranking** and **Phase 1 `page_links` graph edges**). All embeddings and graph extractions run asynchronously in BullMQ worker queues, use a content-hash cache and cost ledger behind a single swappable `ModelProvider` interface (running locally on **Ollama `qwen2.5:3b` + `nomic-embed-text` on our RTX 4060 GPU**), and every answer enforces strict citation verification or explicit refusal."

### System Architecture Diagram

```mermaid
flowchart LR
    UI["Web UI :8080 (React + Vite + Cytoscape.js)"] -->|"JWT /api/*"| API["Fastify API :3000 (/search/hybrid, /ask, /graph/*, /index/*)"]
    API -->|"FTS + pgvector RRF & WITH RECURSIVE"| PG["PostgreSQL 16 + pgvector (Docs, Chunks, KG, Cache & Cost Ledger)"]
    API -->|"Enqueue Crawl / Re-index"| Redis["Redis 7 (BullMQ: crawl-jobs, rag-index-jobs, kg-extract-jobs)"]
    Redis <-->|"Retries, Backoff & DLQ"| Worker["Stateless Workers (Crawl + Embed + KG Extract)"]
    Worker -->|"Atomic Versioned Upserts & Pruning"| PG
    Worker -->|"Swappable ModelProvider"| Ollama["Ollama Container (RTX 4060 CUDA: qwen2.5:3b + nomic-embed-text)"]
    API -->|"Query Embed, Cited QA & Rerank"| Ollama
```

---

## Part 2 — Complete UI Guide (Every Screen, Button, Control & Badge)

Web UI URL: `http://localhost:8080`
Default accounts (from `.env`):

- **Admin (full control + crawl/re-index/DLQ retry):** `admin@example.com` / `change_me_admin_password`
- **Viewer (read-only search, Ask, Graph Explorer, Dashboard):** `viewer@example.com` / `change_me_viewer_password`

### 1. Login Screen (`LoginView.tsx`)

- **What it does:** Authenticates against `POST /auth/login`, receives a signed JWT containing `email` and `role` (`admin` or `viewer`), and stores the session in `sessionStorage`.
- **RBAC behavior:** If you sign in as `viewer`, admin-only forms (**Start New Crawl**, **DLQ Retry**, and **RAG & KG Re-Indexing**) are hidden in the UI and blocked with `403 Forbidden` on the API.

---

### 2. Top Navigation Bar (`App.tsx`)

- **4 Main Tabs:** `Dashboard`, `Search & Browse`, `Ask (RAG / GraphRAG)`, `Graph Explorer` (plus an internal `DocumentView` opened whenever you click any document or citation).
- **Right Side:** Current user email, role badge (`ADMIN` / `VIEWER`), and `Sign Out`.

---

### 3. Dashboard Tab (`DashboardView.tsx` + `Phase2TelemetrySection.tsx`)

What you see from top to bottom:

#### A. Phase 1 Crawl Health Cards (Top Row)

| Card               | Meaning                                                         |
| :----------------- | :-------------------------------------------------------------- |
| **System Status**  | Live API + Postgres + Redis health (`ok` from `GET /health`).   |
| **Active Workers** | Number of connected BullMQ worker processes currently running.  |
| **Queue Length**   | Waiting + active crawl jobs across `crawl-jobs`.                |
| **Active Jobs**    | Crawl jobs currently being fetched/parsed by workers right now. |
| **Completed Jobs** | Total crawl jobs finished in Redis.                             |

#### B. Phase 2 RAG & Knowledge Graph Telemetry (`Phase2TelemetrySection.tsx`)

| Card / Table                    | Exact Meaning                                                                                                                                        |
| :------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Active Chunks**               | Total currently active vector chunks (`is_active = TRUE`) across all chunking profiles (`compact` + `broad`).                                        |
| **KG Nodes / Edges**            | Total Knowledge Graph entities (`Book`, `Author`, `Narrator`, `Genre`, `Series`, `Site`) and typed relations (`WROTE`, `NARRATED`, `LINKS_TO`, etc). |
| **Aliases / Merges**            | Surface name variants stored in `kg_alias` / canonical entity merges logged in `kg_merge_audit`.                                                     |
| **Model Cache Hit Rate**        | Percentage of LLM/embedding calls served directly from PostgreSQL `model_cache` (SHA-256 content-hash hits) without calling Ollama.                  |
| **Est. Cost (Hosted Eq.)**      | Actual spend (`$0.0000` on local Ollama) alongside what the exact same token volume would have cost on `gpt-4o-mini` + `text-embedding-3-small`.     |
| **Chunk Profiles Table**        | Per-profile (`compact` vs `broad`) breakdown of **Active Chunks**, **Docs** covered, and **Inactive** (superseded old-version) chunks.               |
| **Phase 2 BullMQ Queues Table** | Live `Waiting`, `Active`, `Completed`, and `Failed` counts for `rag-index-jobs` and `kg-extract-jobs`.                                               |

#### C. Admin Controls & Crawl/DLQ Panels

- **RAG & KG Re-Indexing (Admin):** Lets an admin filter by site (or all sites), pick `compact` or `broad`, optionally check **Force re-index** or **Import `page_links` edges (`LINKS_TO`)**, and click **Enqueue Indexing** -> returns `202 Accepted` immediately while workers process jobs asynchronously.
- **Start New Crawl (Admin):** Pick site (`books-toscrape`, `librivox`, `standardebooks`, `test-server`), mode (`incremental` or `full`), seed URL, `maxDepth`, `maxPages`, and start a distributed crawl.
- **Crawl Progress (Live Polling):** Shows every crawl job's status, pages crawled/skipped/failed, and lets admins cancel running crawls.
- **Dead-Letter Queue (Failed Jobs):** Shows permanently failed URLs after retries/backoff (`dlq_jobs`) with an admin **Retry** button.

> **What to say on Dashboard:**
> _"Our Dashboard unifies Phase 1 crawl observability with Phase 2 AI telemetry. Notice that indexing never blocks HTTP requests — triggering Re-Indexing returns `202 Accepted` and fans out jobs through Redis/BullMQ. We also track SHA-256 cache hits and hosted-equivalent cost live on every model call."_

---

### 4. Search & Browse Tab (`SearchView.tsx`)

- **Mode Toggle:**
  - **Keyword FTS (Phase 1):** PostgreSQL `tsvector` + `GIN` document-level full-text search with highlighted snippets and catalog browsing pagination.
  - **Hybrid FTS + Vector (Phase 2):** Runs PostgreSQL FTS + `pgvector` cosine similarity (`nomic-embed-text`, 768-dim) combined via **Reciprocal Rank Fusion (RRF)** at the **chunk level** (`GET /search/hybrid`).
- **Hybrid Controls:**
  - **Site Filter:** All sites, `books-toscrape`, `librivox`, `standardebooks`, or `test-server`.
  - **Chunk Profile:** `compact` (450 target tokens / 80 overlap) or `broad` (900 / 120).
  - **Top K:** Number of top fused chunks returned (`1–30`).
  - **LLM Rerank (Bonus +4 pts):** Optional second-stage `qwen2.5:3b` relevance scoring (`0–10`) using `prompts/rerank.md`.
- **Result Badges Explained:**
  - `profile: compact` / `broad`: Which chunk profile was searched.
  - `Reranked`: Appears when bonus LLM re-ranking was enabled.
  - `RRF 0.0328`: Combined Reciprocal Rank Fusion score (`sum(1 / (60 + rank))`).
  - `KW #1`: Rank in keyword full-text search.
  - `Vec #2`: Rank in `pgvector` cosine similarity search.
  - `Rerank 9.0/10`: Score assigned by the LLM reranker.
  - **Heading Breadcrumb (`heading_path`):** e.g., `Book Title > Product Information` showing where in the page structure the chunk lives.

> **What to say on Search & Browse:**
> _"Keyword search alone misses synonyms, while pure vector search can miss exact UPCs or prices. Switching to Hybrid Search fuses both rankings with RRF—so we see exact `KW #` and `Vec #` ranks—and enabling the optional LLM Reranker re-scores top candidates using `qwen2.5:3b`."_

---

### 5. Ask (RAG / GraphRAG) Tab (`AskView.tsx`)

- **Mode Toggle:**
  - **Hybrid RAG:** Retrieves top diverse chunks (`hybridSearch` + `selectDiverseContextChunks`), feeds them into `prompts/rag-answer.md`, and verifies every citation.
  - **GraphRAG (Multi-Hop):** Matches entities in your question to `kg_node` seeds, traverses up to `depth` (`1–4`) hops using SQL `WITH RECURSIVE`, hydrates supporting text chunks from `kg_evidence`, sends both structured graph paths + passages to `prompts/graphrag-answer.md`, and returns a cited answer **plus** the traversed subgraph.
- **Controls:**
  - `Site` filter, `Chunk Profile` (`compact` / `broad`), `Top K` (`6` default), `LLM Rerank` checkbox.
  - When in **GraphRAG** mode: **Graph Depth** (`1–4 hops`) and **Include `page_links` (`LINKS_TO`)**.
  - **Example Chips:** One-click sample questions built into the UI.
- **Understanding Every Element in the Answer Card:**
  - **Mode Badge:** `Hybrid RAG` or `GraphRAG`.
  - **`profile: compact` / `broad`:** Chunk profile used for passage context.
  - **`Reranked`:** Shown when `rerank=true` in RAG mode.
  - **Site Badges (e.g., `librivox`, `standardebooks`):** `citedSites` — which source catalogs backed the verified citations.
  - **`Stripped N invalid citation(s)` (amber badge):** Appears if the LLM invented an out-of-range `[sourceIndex]` and our programmatic `citation-verifier.ts` caught and stripped it automatically.
  - **Amber `Refused — Insufficient Evidence` Banner:** Triggered when `refused: true` or when zero valid retrieved citations remain (prevents hallucinated answers on out-of-corpus questions).
  - **Answer Body + Clickable `[1]` `[2]` Citation Pills:** Clicking `[1]` smoothly scrolls to and highlights Citation Card `#1`.
  - **Verified Citations List:** Shows `[sourceIndex]`, document title (clickable -> opens `DocumentView`), source URL, site badge, document version (`v1`, `v2`), and the quoted snippet.
  - **Traversed Subgraph (GraphRAG only):** Embedded Cytoscape.js preview of the nodes/edges used to answer the question, with **Open in Graph Explorer** to inspect it full-screen.
  - **Retrieved Context Chunks (collapsible `<details>`):** Raw chunks, `RRF`, `KW #`, and `Vec #` scores sent to the prompt.

> **What to say on Ask:**
> _"Notice two safety guarantees here: first, answers must cite retrieved sources using `[N]` pills, and our backend verifier strips any ungrounded citation or flips the response to an explicit Refusal if evidence is missing. Second, in GraphRAG mode, SQL `WITH RECURSIVE` finds multi-hop relationships across books, authors, and narrators and renders the exact traversed subgraph right beneath the answer."_

---

### 6. Graph Explorer Tab (`GraphExplorerView.tsx` + `CytoscapeCanvas.tsx`)

- **Top Search & Controls:**
  - **Search Entity (Name or Alias):** Searches both canonical `kg_node.name` and raw surface variants in `kg_alias` (e.g. searching `"A. Dumas"` finds `"Alexandre Dumas"`).
  - **Entity Type Filter:** `All Types`, `Book`, `Author`, `Narrator`, `Genre`, `Series`, `Site`.
  - **Traversal Depth:** `1`, `2`, `3`, or `4` hops (`GET /graph/nodes/:id/neighbors?depth=...`).
  - **Layout Switcher:** `Force (CoSE)`, `Hierarchy (Breadthfirst)`, `Circle`, `Grid`.
  - **Include `page_links` (`LINKS_TO`) checkbox:** Toggles dashed green crawl-link edges imported from Phase 1 `page_links`.
- **Visual Encoding on the Canvas (`graph-adapter.ts`):**
  - `Book` = Blue rectangle · `Author` = Purple hexagon · `Narrator` = Teal ellipse · `Genre` = Amber diamond · `Series` = Pink tag · `Site` = Slate octagon.
  - **Dashed edges:** `LINKS_TO` bonus crawl edges. **Solid edges:** Core ontology relations (`WROTE`, `NARRATED`, `IN_GENRE`, `IN_SERIES`, `FOLLOWS`, `MENTIONS`, `PUBLISHED_ON`).
- **Right-Side Inspector Panel:**
  - **Click a Node:** Shows type, canonical `key`, JSON `props`, and **Expand Neighbors** (fetches and merges the next hop of neighbors directly into the existing canvas).
  - **Click an Edge:** Shows `Source -> EDGE_TYPE -> Target`, edge properties, and **Provenance Evidence** (`v1` badge, clickable document link opening `DocumentView`, source URL, and exact supporting text `span`).

> **What to say on Graph Explorer:**
> _"Our Knowledge Graph lives directly inside PostgreSQL — no separate Neo4j container — and renders interactively with Cytoscape.js. Every node and edge carries provenance back to `kg_evidence`, so clicking any relationship shows the exact sentence span and document version that proved it."_

---

### 7. Document Detail View (`DocumentView.tsx`)

- Opened by clicking any document title in Search, Ask Citations, or Graph Explorer Edge Provenance.
- Shows document URL, site, status (`active` / `removed`), **Version History** (`v1`, `v2`, ... with content hash & timestamps), **Cleaned Structured Content** (`content_blocks` + `site_fields`), and **Outgoing Links**.

---

## Part 3 — Complete Backend Architecture (Plain English + Code Map)

### 1. Docker Services (`docker-compose.yml`)

| Container     | Image / Tech                   |  Port   | Responsibility                                                                                                          |
| :------------ | :----------------------------- | :-----: | :---------------------------------------------------------------------------------------------------------------------- |
| `postgres`    | `pgvector/pgvector:pg16`       | `5432`  | Single ACID store for crawled docs, versions, `GIN` FTS, `pgvector` HNSW embeddings, Knowledge Graph, cache, and usage. |
| `redis`       | `redis:7-alpine`               | `6379`  | BullMQ broker for `crawl-jobs`, `rag-index-jobs`, and `kg-extract-jobs` plus rate limiting and seen-URL sets.           |
| `api`         | Fastify + OpenAPI + TypeScript | `3000`  | Auth, REST endpoints, Swagger at `/docs`, hybrid search, `/ask` RAG/GraphRAG orchestration, and job enqueueing.         |
| `worker`      | Node + Playwright + BullMQ     |    —    | Runs scraping (`crawl-jobs`), chunking+embedding (`rag-index-jobs`), and KG extraction (`kg-extract-jobs`).             |
| `web`         | React + Vite + Nginx           | `8080`  | Serves the SPA and proxies `/api/*` to `api:3000`.                                                                      |
| `test-server` | Node HTTP server               | `4000`  | Local deterministic fault-injection & mutable-book server (`POST /admin/mutable/:slug/bump\|remove\|restore`).          |
| `ollama`      | `ollama/ollama:latest` (CUDA)  | `11434` | Runs `qwen2.5:3b` and `nomic-embed-text` on RTX 4060 GPU (`OLLAMA_NUM_PARALLEL=2`, `OLLAMA_MAX_LOADED_MODELS=2`).       |

---

### 2. PostgreSQL Schema (`packages/db/migrations/`)

- **Phase 1 (`001_initial_schema.sql`):** `users`, `crawls`, `raw_pages`, `documents`, `document_versions`, `page_links`, `dlq_jobs`.
- **Phase 2 RAG & Telemetry (`002_phase2_rag_pgvector.sql`):**
  - `document_chunks`: `(document_id, document_version, chunk_profile, chunk_index)` with `embedding vector(768)` (`HNSW` cosine index), generated `content_tsv` (`GIN` FTS index), `heading_path text[]`, `block_types text[]`, `content_hash`, and `is_active boolean`.
  - `model_cache`: keyed by SHA-256 `(provider, model, operation, prompt_version, payload_hash)`.
  - `model_usage_logs`: appends prompt/completion tokens, latency, `estimated_cost_usd`, `hosted_equivalent_cost_usd`, and `cached` flag on every call.
- **Phase 2 Knowledge Graph (`003_knowledge_graph.sql`):**
  - `kg_node`: unique `(type, key)` enforced by `CHECK` constraint (`Book`, `Author`, `Narrator`, `Genre`, `Series`, `Site`).
  - `kg_alias`: surface forms (`alias`, `normalized_alias`) mapped to `node_id` for alias search.
  - `kg_edge`: unique `(type, src_id, dst_id, props)` enforced by `CHECK` constraint (`WROTE`, `NARRATED`, `IN_GENRE`, `IN_SERIES`, `FOLLOWS`, `MENTIONS`, `PUBLISHED_ON`, `LINKS_TO`).
  - `kg_evidence`: provenance linking `node_id` or `edge_id` -> `(document_id, document_version, chunk_id, source_url, span)`.
  - `kg_merge_audit`: logs entity-resolution merges for precision auditing (`npm run audit:merges`).

---

### 3. Swappable LLM Layer (`packages/llm/src/`)

- **One Interface (`types.ts` + `factory.ts`):** `ModelProvider` exposes `embed()`, `chatText()`, and `chatJson()` (`createModelProviderFromEnv()` supports `ollama` and `openai`).
- **SHA-256 Caching (`cache.ts`):** Hashes provider, model, operation, prompt version, and normalized inputs before calling Ollama; records both cache hits and misses in `model_usage_logs` (`cost.ts`).
- **JSON Reliability (`json-parser.ts`):** Strips markdown fences and executes one automated Zod validation + repair retry if an LLM returns malformed JSON.
- **Versioned Prompts (`prompts/*.md` + `prompt-loader.ts`):**
  - `prompts/rag-answer.md` (`v1`) — grounded RAG QA JSON (`answer`, `refused`, `citations`).
  - `prompts/graphrag-answer.md` (`v1`) — multi-hop graph facts + passage synthesis JSON.
  - `prompts/kg-extract.md` (`v1`) — fixed-ontology node/edge extraction JSON.
  - `prompts/rerank.md` (`v1`) — `0..10` candidate relevance scoring JSON.

---

### 4. Structure-Aware Chunking, Hybrid Retrieval & Grounded QA (`packages/rag/src/`)

- **Chunking (`chunking/chunker.ts`, `table-splitter.ts`):**
  - Consumes Phase 1's typed `content_blocks` (`heading`, `paragraph`, `list`, `table`) plus a synthetic `metadata` block from `site_fields`.
  - Preserves active `heading_path` breadcrumbs and **never splits HTML/Markdown tables mid-row** (oversized tables split strictly on row boundaries and repeat the Markdown header row in continuation chunks).
  - Compares two profiles: **`compact`** (`450` target tokens / `80` overlap) vs **`broad`** (`900` / `120`).
- **Versioned Re-Indexing (`packages/db/src/repositories/chunk-repository.ts`):**
  - Atomically wraps `UPDATE document_chunks SET is_active = FALSE` + `INSERT ... ON CONFLICT DO UPDATE` inside `BEGIN ... COMMIT` so updated documents (`vN -> vN+1`) never leak stale chunks into search.
- **Hybrid Retrieval + Rerank (`retrieval/hybrid-retriever.ts`, `rrf.ts`, `reranker.ts`):**
  - Runs PostgreSQL `ts_rank_cd` FTS + `pgvector` `<=>` cosine distance over `is_active = TRUE` chunks (filtered by `chunk_profile` and optional `site`), fuses via **RRF** (`1 / (60 + rank)`), and optionally applies LLM re-ranking (+4 bonus).
- **Grounded QA & Citation Verification (`qa/rag-answer-service.ts`, `citation-verifier.ts`, `context-selector.ts`):**
  - `selectDiverseContextChunks()` prevents one long document from hogging all context slots on multi-source queries.
  - `verifyAndNormalizeCitations()` removes any citation pointing to a non-retrieved `sourceIndex`; if `refused === true` or zero verified citations remain on a non-refusal, forces `refused: true` with a safe refusal message.

---

### 5. Track 1 GraphRAG Pipeline (`packages/rag/src/graph/` + `apps/worker/src/`)

1. **Per-Chunk BullMQ Pipeline:**
   - `rag-index-jobs` chunks, embeds, stores chunks, prunes stale KG evidence (`document_version < current_version`), and enqueues `kg-extract-jobs` **for `compact` chunks only** (preventing duplicate extraction on `broad`).
2. **Hybrid Extraction (`kg-extract-processor.ts`):**
   - `metadata` chunks -> **deterministic** Phase 1 selector mapping (`deterministic-extractor.ts`: `WROTE`, `NARRATED`, `IN_GENRE`, `PUBLISHED_ON`) at `$0` LLM cost.
   - `table` chunks -> skipped (readers already captured deterministically from `site_fields.readers`).
   - Narrative (`paragraph` / `list`) chunks -> `qwen2.5:3b` via `prompts/kg-extract.md` (`llm-extractor.ts`), strictly validated against `graph/ontology.md` with Zod (invalid relations rejected).
3. **Two-Tier Entity Resolution (`entity-resolver.ts`):**
   - _Tier 1:_ NFKD normalize, strip author birth/death dates (`(1802 - 1870)`), honorifics (`Prof.`, `Dr.`), `"Last, First"` inversion, and LibriVox/Standard Ebooks title suffixes (`(Version 4 Dramatic Reading)`).
   - _Tier 2:_ Matches abbreviated person initials (`"A. Dumas"` -> `"Alexandre Dumas"`) by surname + compatible initial against existing `kg_node` rows and logs every merge in `kg_merge_audit`.
4. **GraphRAG Traversal (`packages/db/src/repositories/kg-query-repository.ts` + `graphrag-service.ts`):**
   - Extracts candidate entity terms from the question, finds seed `kg_node` rows (matching names + `kg_alias`), runs a **cycle-safe SQL `WITH RECURSIVE`** traversal (`1..4` hops, tracking `visited` path arrays), hydrates supporting chunks via `kg_evidence`, and formats structured graph paths + passages for `prompts/graphrag-answer.md`.
5. **Bonus `LINKS_TO` Edges (`importPageLinksAsKgEdges()`):**
   - Imports Phase 1 `page_links` between crawled documents whose `Book` nodes exist in the KG as `LINKS_TO` edges with `kg_evidence`.

---

### 6. Complete REST API Reference (`apps/api`)

Swagger / OpenAPI 2.0.0 UI: `http://localhost:3000/docs`

| Method & Path                      | Role     | Purpose                                                                      |
| :--------------------------------- | :------- | :--------------------------------------------------------------------------- |
| `GET /health`                      | Public   | Postgres, Redis, and BullMQ queue/worker health status                       |
| `POST /auth/login`                 | Public   | Issue JWT for `admin` or `viewer`                                            |
| `GET /sites`                       | `viewer` | List supported site adapters (`books-toscrape`, `librivox`, etc.)            |
| `POST /crawls`                     | `admin`  | Start a distributed crawl (`incremental` or `full`)                          |
| `GET /crawls`, `GET /crawls/:id`   | `viewer` | List crawls and live crawl metrics                                           |
| `POST /crawls/:id/cancel`          | `admin`  | Cancel an active crawl                                                       |
| `GET /documents`, `/documents/:id` | `viewer` | Paginated document catalog & cleaned structured blocks                       |
| `GET /documents/:id/versions`      | `viewer` | Historical versions (`v1`, `v2`, ...) for a document                         |
| `GET /pages/:id/raw`               | `admin`  | Inspect raw fetched HTML snapshot                                            |
| `GET /search`                      | `viewer` | Phase 1 PostgreSQL full-text document search                                 |
| `GET /dlq`, `POST /dlq/:id/retry`  | `admin`  | View and retry failed Dead-Letter Queue jobs                                 |
| `GET /search/hybrid`               | `viewer` | **Phase 2:** FTS + `pgvector` RRF chunk search + optional LLM rerank         |
| `POST /ask`                        | `viewer` | **Phase 2:** Grounded Q&A (`mode: "rag"` or `"graph"`, citations, subgraph)  |
| `GET /graph/nodes`                 | `viewer` | **Phase 2:** Search KG nodes by name/alias and optional type                 |
| `GET /graph/nodes/:id/neighbors`   | `viewer` | **Phase 2:** `WITH RECURSIVE` multi-hop neighborhood subgraph                |
| `GET /index/stats`                 | `viewer` | **Phase 2:** Chunk, KG, cache, token/cost ledger, and queue stats            |
| `POST /index/reindex`              | `admin`  | **Phase 2:** Enqueue `rag-index-jobs` (`202`) + optional `page_links` import |

---

## Part 4 — Presentation Defense Cheat Sheet (Likely Q&A)

1. **Why PostgreSQL + `pgvector` instead of Neo4j + Qdrant?**
   - Keeping documents, versions, FTS (`GIN`), vector embeddings (`HNSW`), and the Knowledge Graph (`kg_node`, `kg_edge`, `kg_evidence`) in one ACID database lets us join hybrid RRF scores, filter `is_active = TRUE` by `document_version`, and traverse multi-hop graphs with `WITH RECURSIVE` in SQL—with zero cross-database sync drift.
2. **Why choose Track 1 (GraphRAG) over Track 2 (Structured Extraction)?**
   - Our Books & Literature corpus spans 3 independent catalogs (`books-toscrape`, `librivox`, `standardebooks`) connected by shared Authors, Narrators, Genres, Series, and hyperlinks (`LINKS_TO`). GraphRAG connects them into a queryable multi-hop graph (`Author -> WROTE -> Book <- NARRATED <- Narrator`).
3. **Why run `qwen2.5:3b` + `nomic-embed-text` on local Ollama instead of OpenAI?**
   - Zero API cost (`$0.0000`), full local reproducibility on our RTX 4060 GPU (8 GB VRAM, ~1.7–4s per chat call and ~7–10 ms per embedding), and every call sits behind one `ModelProvider` interface (`LLM_PROVIDER=ollama | openai`) so switching to hosted OpenAI or `qwen2.5:7b` takes only an env var change.
4. **How do you prevent LLM hallucinations and ungrounded answers?**
   - Three layers: (1) strict JSON schema prompting (`prompts/rag-answer.md` / `graphrag-answer.md`) requiring `[sourceIndex]` citations, (2) programmatic `verifyAndNormalizeCitations()` stripping any fabricated citation index, and (3) automatic fallback to `refused: true` when no verified retrieved citation supports the answer.
5. **What happens when a scraped page changes (`v1 -> v2`) or is deleted?**
   - `replaceDocumentChunks()` atomically marks `v1` chunks `is_active = FALSE` inside a transaction while inserting `v2` chunks, and `pruneStaleDocumentKgEvidence()` deletes `kg_evidence` rows for `document_version < v2` and cleans up orphan edges/nodes—preventing stale prices or removed books from leaking into answers.
6. **How do you avoid splitting tables or losing section context during chunking?**
   - Our chunker consumes Phase 1's typed `content_blocks` rather than raw character slices: it tracks `heading_path` breadcrumbs and uses `table-splitter.ts` to keep every table row intact, repeating the Markdown header row if a large table spans multiple chunks.
7. **Why compare two chunking profiles (`compact` vs `broad`)?**
   - `compact` (`450 / 80` tokens) yields tighter vector embeddings for single-fact precision (prices, UPCs, word counts), while `broad` (`900 / 120` tokens) keeps full multi-row chapter tables and biographies together in fewer chunks.
8. **How does your Knowledge Graph avoid duplicate nodes for the same author or book across sites?**
   - Two-tier entity resolution (`entity-resolver.ts`): Tier 1 normalizes Unicode, strips life dates like `(1802 - 1870)`, inverts `"Last, First"`, and strips LibriVox tags like `(Version 4 Dramatic Reading)`; Tier 2 matches compatible initials (`"A. Dumas"` -> `"Alexandre Dumas"`), preserving raw surface strings in `kg_alias` and auditing merges in `kg_merge_audit`.
9. **Why do you NOT run LLM/embedding work inside HTTP API endpoints?**
   - Indexing hundreds of documents takes minutes of GPU/LLM work; keeping all embedding and KG extraction inside BullMQ workers (`rag-index-jobs`, `kg-extract-jobs`) keeps API responses instantaneous (`202 Accepted`), supports horizontal scaling, and gives us automatic exponential retries and Dead-Letter Queue persistence.
10. **What is a real limitation of RAG / GraphRAG you observed?**
    - Global corpus-wide counting questions (e.g., _"How many total books are about animals?"_) can mislead top-K retrieval because only a subset of chunks fits in the prompt—for example, `qwen2.5:3b` once mistook `chapterCount: 67` on one animal audiobook for the total book count, whereas SQL (`COUNT(*)`) gives the exact answer (`8`). RAG excels at grounded synthesis and multi-hop links, while SQL aggregation excels at exact global counts.

---

## Part 5 — Complete Demo Video Script (`<= 10 Minutes`)

Target runtime: **~9 minutes** (leaves a safe margin under the 10-minute limit).

### Pre-Recording Checklist (Do This Before Pressing Record)

1. Confirm all 7 Docker containers are up (`docker compose ps`) and both queues in Dashboard (`rag-index-jobs` & `kg-extract-jobs`) show `Waiting = 0` and `Active = 0`.
2. Confirm `eval/summary.md`, `eval/merge-audit.json`, and `exports/phase2-db-dump.sql` have been generated (`npm run eval:phase2`, `npm run audit:merges`, `npm run dump:db`).
3. Open these browser tabs & windows side-by-side:
   - **Browser Tab 1:** `http://localhost:8080` (signed in as `admin@example.com` / `change_me_admin_password`)
   - **Browser Tab 2:** `http://localhost:3000/docs` (Swagger UI)
   - **Terminal Window (PowerShell):** Ready in the workspace root (`C:\Users\jeffr\Desktop\OnRamp\distributed-web-scraper phase 2`).

---

### Scene 1 (`0:00 – 1:00`) — Architecture, Stack & Track Declaration

**On-Screen Actions:**

1. Start in Terminal: run `docker compose ps` and `docker compose exec -T ollama ollama list`.
2. Switch to **Browser Tab 2 (`http://localhost:3000/docs`)** and scroll briefly to show the **RAG Search**, **RAG QA**, **Knowledge Graph**, and **Indexing** endpoint tags.

**Say This:**

> "Hi everyone — today I'm presenting Phase 2 of our Distributed Web Scraper for Books & Literature Catalogs across `books.toscrape.com`, `librivox.org`, and `standardebooks.org`.
>
> For Part C we implemented **Track 1 — GraphRAG**, along with both bonuses: **LLM candidate re-ranking** and **Phase 1 `page_links` imported as `LINKS_TO` graph edges**.
>
> Here in `docker compose ps`, everything runs in seven containers: PostgreSQL 16 with `pgvector`, Redis 7 for BullMQ queues, our Fastify API, stateless workers, the React + Cytoscape.js Web UI, a local mutable test server, and Ollama running `qwen2.5:3b` and `nomic-embed-text` locally on our RTX 4060 GPU—all behind one swappable `ModelProvider` interface so we can swap to OpenAI via environment variables with zero code changes."

---

### Scene 2 (`1:00 – 2:15`) — Queued Indexing, Content-Hash Cache & Telemetry

**On-Screen Actions:**

1. Switch to **Browser Tab 1 (`http://localhost:8080`)** on the **Dashboard** tab.
2. Point with your cursor over the **Phase 2 RAG & Knowledge Graph Telemetry** cards (`Active Chunks`, `KG Nodes / Edges`, `Aliases / Merges`, `Model Cache Hit Rate`, `Est. Cost (Hosted Eq.)`), the **Chunk Profiles** table (`compact` and `broad`), and the **Phase 2 BullMQ Queues** table.
3. Scroll to **RAG & KG Re-Indexing (Admin)**: choose Site `test-server`, Profile `compact`, check **Import `page_links` edges (`LINKS_TO`)**, and click **Enqueue Indexing**.

**Say This:**

> "On the Dashboard, all embedding and Knowledge Graph work runs asynchronously in BullMQ worker queues—never blocking HTTP requests. Watch what happens when I trigger an admin re-index for `test-server`: the API immediately returns `202 Accepted` and pushes jobs to `rag-index-jobs` and `kg-extract-jobs`.
>
> Because every model call passes through our SHA-256 `model_cache` table in PostgreSQL, unchanged chunks hit the cache without re-invoking Ollama, and our usage ledger tracks tokens, latency, `$0.0000` local cost, and hosted-equivalent OpenAI cost live."

---

### Scene 3 (`2:15 – 3:30`) — Structure-Aware Chunking & Hybrid Search (`FTS + pgvector RRF`)

**On-Screen Actions:**

1. Click the **Search & Browse** tab.
2. Click **Hybrid FTS + Vector (Phase 2)**.
3. Type `Huckleberry Finn Mark Twain`, keep Profile `compact` and **LLM Rerank** unchecked, and click **Search**.
4. Point to the `RRF`, `KW #`, `Vec #` score badges and `heading_path` breadcrumb.
5. Now switch Profile to `broad`, check **LLM Rerank (Bonus +4 pts)**, and click **Search** again—point to the `Reranked` and `Rerank X/10` badges.

**Say This:**

> "In Search & Browse, we can compare Phase 1 keyword full-text search against Phase 2 Hybrid Chunk Search. Our chunker consumes Phase 1's structured `content_blocks`, preserves heading breadcrumbs, and never splits HTML tables mid-row.
>
> Here we retrieve candidates using both PostgreSQL `GIN` full-text search and `pgvector` HNSW cosine similarity, fusing them via Reciprocal Rank Fusion—notice each chunk displays its exact `RRF`, `KW #`, and `Vec #` ranks. We also built two profiles (`compact` at 450 tokens vs `broad` at 900 tokens) and our bonus LLM re-ranker, which re-scores top results using `qwen2.5:3b`."

---

### Scene 4 (`3:30 – 5:45`) — Ask Page: Multi-Source RAG, Multi-Hop GraphRAG & Refusal

**On-Screen Actions:**

1. Click the **Ask (RAG / GraphRAG)** tab.
2. **Test 1 — Multi-Source Hybrid RAG (`mode: Hybrid RAG`):**
   - Paste:
     `Compare Mark Twain's 'The Adventures of Huckleberry Finn' across LibriVox and Standard Ebooks, including audiobook runtime/chapters and ebook word count.`
   - Click **Ask RAG**.
   - Click `[1]` and `[2]` citation pills in the answer to highlight the `librivox` and `standardebooks` citation cards.
3. **Test 2 — Multi-Hop GraphRAG:**
   - Click **GraphRAG (Multi-Hop)** at the top (`depth = 2`, optionally check **Include `page_links`**).
   - Paste:
     `Which narrator read both Travel & Geography audiobooks written by Frank G. Carpenter on LibriVox, and what are the two book titles?`
   - Click **Ask GraphRAG**.
   - Scroll down to show the **Verified Citations** and the inline **Traversed Subgraph** Cytoscape preview.
4. **Test 3 — Unanswerable Refusal:**
   - Paste:
     `What is the ISBN and GBP price of 'Martian Sourdough Baking: 2099 Edition' on Books to Scrape?`
   - Click **Ask GraphRAG** (or **Ask RAG**).
   - Point to the amber **Refused — Insufficient Evidence** banner and zero citations.

**Say This:**

> "On the Ask page, let's test three key behaviors. First, in Hybrid RAG mode, I'll ask a cross-site comparison question for _The Adventures of Huckleberry Finn_. Our multi-source selector ensures chunks from both `librivox` and `standardebooks` reach the prompt, and clicking `[1]` or `[2]` jumps straight to the verified source document and snippet.
>
> Next, I switch to **GraphRAG (Multi-Hop)** mode and ask a multi-hop question connecting an Author, a Genre, and a shared Narrator across multiple LibriVox books. Behind the scenes, PostgreSQL executes a cycle-safe `WITH RECURSIVE` traversal over `kg_node` and `kg_edge`, hydrates the supporting `kg_evidence` chunks, and attaches both verified citations and the traversed subgraph.
>
> Finally, let's test an unanswerable trap question about a fake book. Because no retrieved chunk supports it, our citation verifier enforces an explicit **Refused — Insufficient Evidence** response with zero hallucinations."

---

### Scene 5 (`5:45 – 7:30`) — Interactive Cytoscape.js Graph Explorer

**On-Screen Actions:**

1. From the previous GraphRAG answer, click **Open in Graph Explorer** (or open the **Graph Explorer** tab, search `H. G. Wells` or `Rudyard Kipling`, and select the node).
2. Check **Include `page_links` (`LINKS_TO`)** to reveal dashed green crawl-link edges.
3. Switch **Layout** from `Force (CoSE)` to `Hierarchy` and back.
4. Click a node in the canvas, inspect its properties, and click **Expand Neighbors**.
5. Click a solid or dashed edge in the canvas, inspect its **Provenance Evidence** (`span`, `v1`), and click **Open Document** to open `DocumentView` showing `Version History` and `Cleaned Structured Content`.

**Say This:**

> "Clicking **Open in Graph Explorer** takes that subgraph into our full Cytoscape.js workspace. Nodes are color- and shape-coded across our fixed 6-type ontology: `Book`, `Author`, `Narrator`, `Genre`, `Series`, and `Site`.
>
> Toggling **Include `page_links`** overlays dashed `LINKS_TO` edges imported directly from Phase 1 hyperlinks. Clicking any node lets us expand additional hops on demand, and clicking any edge displays its exact `kg_evidence` provenance span and document version—linking straight to the cleaned document view."

---

### Scene 6 (`7:30 – 8:30`) — Versioned Re-Indexing & Stale Evidence Pruning

**On-Screen Actions:**

1. Switch to Terminal and bump `book-1` on the local `test-server`:
   ```powershell
   Invoke-RestMethod -Method Post http://localhost:4000/admin/mutable/book-1/bump
   ```
2. Trigger an incremental crawl on `test-server` from **Dashboard -> Start New Crawl** (seed URL `http://test-server:4000/mutable`, mode `incremental`, maxDepth `2`, maxPages `10`).
3. Once it completes (~5 seconds), open `book-1` in **Search & Browse -> DocumentView** (or run the SQL check in terminal):
   ```powershell
   docker compose exec -T postgres psql -U scraper -d scraper -c "SELECT chunk_profile, document_version, is_active, count(*) FROM document_chunks WHERE source_url LIKE '%/mutable/book-1' GROUP BY chunk_profile, document_version, is_active ORDER BY chunk_profile, document_version;"
   ```

**Say This:**

> "To prove versioned re-indexing works end to end without stale data leaks, I just bumped `book-1` on our mutable test server to `v2` and ran an incremental crawl. As soon as the crawl worker saves `v2`, `rag-index-jobs` atomically marks `v1` chunks `is_active = FALSE` in a transaction, embeds `v2`, and `kg-maintenance` prunes stale `v1` evidence from the Knowledge Graph—so searches and answers never return outdated prices."

---

### Scene 7 (`8:30 – 9:15`) — Part B Evaluation, Merge Audit & Database Dump

**On-Screen Actions:**

1. In Terminal, show the summary tables and exports:
   ```powershell
   Get-Content eval/summary.md
   Get-Content eval/merge-audit.json | Select-Object -First 35
   Get-Item exports/phase2-db-dump.sql | Select-Object Name, Length
   ```

**Say This:**

> "Finally, here are our Part B evaluation results across all 30 ground-truth questions—10 single-fact, 6 multi-source, 8 multi-hop, 2 listing, and 4 unanswerable—comparing `rag-compact`, `rag-broad`, `rag-compact` with LLM re-ranking, and `graphrag-compact`, along with our 10-question human-agreement check.
>
> We also exported our 20+ hand-checked entity-resolution merge audit in `eval/merge-audit.json` and a full reproducible PostgreSQL + `pgvector` + Knowledge Graph dump in `exports/phase2-db-dump.sql`. Thank you for watching!"
