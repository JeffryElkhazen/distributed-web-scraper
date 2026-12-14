# Phase 2, Task 2.11 — Phase 2 REST API Endpoints & OpenAPI Docs (`apps/api`)

## Goal

Expose the Phase 2 RAG retrieval, GraphRAG traversal, Knowledge Graph inspection, usage telemetry, and asynchronous BullMQ re-indexing capabilities through `apps/api` under the same JWT RBAC (`admin` / `viewer`) and OpenAPI/Swagger (`/docs`, `/docs/json`) contract as Phase 1.

---

## Files Created & Modified

| Package / Path | File                          | Purpose                                                                                                               |
| :------------- | :---------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| **`apps/api`** | `package.json`                | Adds `@scraper/llm` and `@scraper/rag` workspace dependencies                                                         |
| **`apps/api`** | `Dockerfile`                  | Includes `@scraper/rag` build/dist and copies `prompts/` into the production runner stage                             |
| **`apps/api`** | `src/routes/phase2-routes.ts` | Modular Fastify route registration for all 6 Phase 2 endpoints with Zod validation and Swagger tags                   |
| **`apps/api`** | `src/app.ts`                  | Accepts optional `phase2` dependencies on `ApiDeps`, bumps OpenAPI spec to `2.0.0`, and registers Phase 2 routes      |
| **`apps/api`** | `src/index.ts`                | Wires cached `ModelProvider`, `HybridRetriever`, `RagAnswerService`, `GraphRagService`, KG queries, and BullMQ queues |
| **`apps/api`** | `tests/phase2-api.test.ts`    | Integration-style `app.inject()` tests covering RBAC, Zod validation, `rerank=false`, refusals, 404/502/503           |

---

## Phase 2 Endpoints & RBAC Matrix

| Method & Path                    | Role Required | Purpose                                                                                              |
| :------------------------------- | :------------ | :--------------------------------------------------------------------------------------------------- |
| `GET /search/hybrid`             | `viewer`      | Keyword FTS + `pgvector` RRF search with optional `site`, `chunkProfile`, and `rerank`               |
| `POST /ask`                      | `viewer`      | Question answering dispatching between `mode="rag"` and `mode="graph"` (returns `subgraph`)          |
| `GET /graph/nodes`               | `viewer`      | Searches `kg_node` and `kg_alias` by name/alias and optional node `type` filter                      |
| `GET /graph/nodes/:id/neighbors` | `viewer`      | Runs cycle-safe `WITH RECURSIVE` traversal (`depth` 1–4, `includeLinkEdges` toggle)                  |
| `GET /index/stats`               | `viewer`      | Aggregates chunk counts, KG stats, token/cost ledger, queue metrics, and merge audits                |
| `POST /index/reindex`            | `admin`       | Enqueues single or bulk active docs onto `rag-index-jobs` (`202`), plus optional `page_links` import |

---

## Request Lifecycle Diagram

```mermaid
flowchart LR
    Client["Client / Web UI (Bearer JWT)"] --> Fastify["Fastify + Zod Validation (phase2-routes.ts)"]
    Fastify -->|"GET /search/hybrid"| Hybrid["HybridRetriever (FTS + pgvector + RRF + optional Rerank)"]
    Fastify -->|"POST /ask (mode=rag)"| RagQA["RagAnswerService (Cited Answer / Refusal)"]
    Fastify -->|"POST /ask (mode=graph)"| GraphQA["GraphRagService (WITH RECURSIVE + Cited Answer)"]
    Fastify -->|"GET /graph/nodes/*"| KG["kg-query-repository.ts"]
    Fastify -->|"POST /index/reindex (admin)"| Queue["BullMQ rag-index-jobs -> Asynchronous Worker"]
```

---

## How It Works & Why Each Decision Was Made

### 1. Explicit `booleanQueryParamSchema` Instead of `z.coerce.boolean()`

- **How:** Query parameters (`?rerank=false`, `?includeLinkEdges=false`) arrive as URL strings in Fastify. `phase2-routes.ts` validates them with an explicit union over `boolean | 'true' | 'false' | '1' | '0'` rather than `z.coerce.boolean()`.
- **Why:** In JavaScript, `Boolean('false') === true`, so `z.coerce.boolean()` silently turns `?rerank=false` into `true` and triggers unwanted LLM calls. Strict literal parsing guarantees `?rerank=false` and `?includeLinkEdges=false` are respected reliably.

### 2. Async Queue-Backed Re-Indexing (`202 Accepted`)

- **How:** `POST /index/reindex` validates `{ documentId, site, chunkProfile, force, importPageLinks }`, verifies any single document exists and is `active`, and pushes `manual_reindex` jobs onto BullMQ `rag-index-jobs` (returning `202` immediately). Bulk mode paginates active documents in pages of 100.
- **Why:** Embedding hundreds of chunks and extracting KG triples across a corpus takes minutes and can hit rate limits. Enqueueing onto BullMQ keeps HTTP requests non-blocking while inheriting worker retries, backoff, and DLQ tracking.

### 3. Modular Route Plugin + Runtime `prompts/` in Docker

- **How:** All Phase 2 routes live in `apps/api/src/routes/phase2-routes.ts` and register into `buildApiApp` with optional `deps.phase2` (returning `503` when unconfigured). `apps/api/Dockerfile` copies `prompts/` into the `runner` stage.
- **Why:** Keeping `phase2-routes.ts` separate avoids bloating `app.ts` beyond 400–550 lines and keeps Phase 1 test mocks untouched. Copying `prompts/` ensures `loadPromptTemplate()` resolves `prompts/rerank.md`, `prompts/rag-answer.md`, and `prompts/graphrag-answer.md` inside containers.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check`: all passed
- `npm run test:coverage`: **44/44 test files, 201/201 tests passed** (91.52% statements/lines, 82.39% branches, 89.17% functions; `phase2-routes.ts` 97.83% lines, `app.ts` 97.78% lines)

---

## Try It Yourself

```powershell
# Authenticate as admin
$login = Invoke-RestMethod -Method Post -Uri http://localhost:3000/auth/login `
  -ContentType 'application/json' `
  -Body '{"email":"admin@example.com","password":"your-admin-password"}'
$headers = @{ Authorization = "Bearer $($login.token)" }

# 1) Hybrid search with rerank disabled vs enabled
Invoke-RestMethod -Headers $headers -Uri "http://localhost:3000/search/hybrid?q=Austen&rerank=false&topK=5"

# 2) Ask in RAG vs GraphRAG mode
Invoke-RestMethod -Method Post -Headers $headers -Uri http://localhost:3000/ask `
  -ContentType 'application/json' `
  -Body '{"question":"Which books by Jane Austen appear in LibriVox?","mode":"graph","depth":2}'

# 3) Inspect KG neighborhood & index telemetry
Invoke-RestMethod -Headers $headers -Uri "http://localhost:3000/graph/nodes?q=Austen&type=Author"
Invoke-RestMethod -Headers $headers -Uri "http://localhost:3000/index/stats"
```
