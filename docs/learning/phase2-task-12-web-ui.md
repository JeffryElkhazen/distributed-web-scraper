# Phase 2, Task 2.12 — Phase 2 Web UI: Ask Page, Hybrid Search & Interactive Cytoscape.js Graph View (`apps/web`)

## Goal

Upgrade the React + Vite frontend (`apps/web`) to expose all Phase 2 RAG, Hybrid Search, Knowledge Graph exploration, and asynchronous indexing capabilities under the existing JWT authentication flow.

---

## Files Created & Modified

| Package / Path | File                                                                | Purpose                                                                                                                                   |
| :------------- | :------------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------- |
| **`apps/web`** | `package.json`                                                      | Adds `cytoscape` and `@types/cytoscape` for interactive Knowledge Graph rendering                                                         |
| **`apps/web`** | `src/api/phase2-types.ts`                                           | Readonly TypeScript interfaces matching `/search/hybrid`, `/ask`, `/graph/*`, `/index/stats`, and `/index/reindex`                        |
| **`apps/web`** | `src/api/client.ts`                                                 | Adds `hybridSearch()`, `ask()`, `searchGraphNodes()`, `getGraphNeighbors()`, `getIndexStats()`, and `triggerReindex()` on `ApiClient`     |
| **`apps/web`** | `src/utils/citations.ts`                                            | XSS-safe `parseCitedAnswer()` token splitter plus `formatUsd()` and `formatCacheHitRate()` formatters                                     |
| **`apps/web`** | `src/utils/graph-adapter.ts`                                        | Pure Cytoscape.js mapper (`subgraphToCytoscapeElements`), immutable `mergeSubgraphs()`, stylesheet, and layout configurations             |
| **`apps/web`** | `src/components/CytoscapeCanvas.tsx`                                | Reusable React wrapper managing a Cytoscape.js `Core` instance, node/edge tap selection, layout updates, and cleanup                      |
| **`apps/web`** | `src/components/AskView.tsx`                                        | Ask page with `Hybrid RAG` vs `GraphRAG` toggle, site/profile/topK/rerank/depth controls, clickable `[N]` citations, and subgraph preview |
| **`apps/web`** | `src/components/GraphExplorerView.tsx`                              | Interactive Graph Explorer with entity search, layout switcher, `LINKS_TO` toggle, neighbor expansion, and edge provenance inspector      |
| **`apps/web`** | `src/components/SearchView.tsx`                                     | Adds `Full-Text (Phase 1)` vs `Hybrid FTS + Vector (Phase 2)` mode toggle with chunk score badges (`RRF`, `KW #`, `Vec #`, `Rerank`)      |
| **`apps/web`** | `src/components/Phase2TelemetrySection.tsx`                         | Displays chunk profile counts, KG totals, model cache hit rate, USD cost ledger, BullMQ Phase 2 queues, and admin re-index form           |
| **`apps/web`** | `src/components/DashboardView.tsx`                                  | Integrates `Phase2TelemetrySection` cleanly alongside Phase 1 crawl & DLQ polling                                                         |
| **`apps/web`** | `src/App.tsx` & `src/components/DocumentView.tsx`                   | Adds `Ask (RAG / GraphRAG)` and `Graph Explorer` tabs, context-aware `returnTab`, and subgraph handoff from Ask to Graph Explorer         |
| **`apps/web`** | `src/styles.css` & `nginx.conf`                                     | Responsive styles for citations, refusal alerts, and graph layout; increases Nginx `/api/` timeouts to `180s` for local Ollama QA calls   |
| **`apps/web`** | `tests/phase2-client.test.ts` & `tests/citations-and-graph.test.ts` | Unit tests covering all new `ApiClient` methods, XSS-safe citation parsing, graph element mapping, and immutable subgraph merging         |

---

## Frontend Architecture & Navigation Flow

```mermaid
flowchart LR
    Topbar["App.tsx Topbar (JWT Session)"] --> Dashboard["DashboardView + Phase2TelemetrySection"]
    Topbar --> Search["SearchView (FTS / Hybrid FTS+Vector)"]
    Topbar --> Ask["AskView (Hybrid RAG / GraphRAG + Citations)"]
    Topbar --> Graph["GraphExplorerView (CytoscapeCanvas + Provenance)"]
    Ask -->|"Open in Graph Explorer"| Graph
    Search -->|"Click Document"| Doc["DocumentView (Context-aware Back)"]
    Ask -->|"Click Citation [N] / Chunk"| Doc
    Graph -->|"Click Edge Evidence Doc"| Doc
```

---

## How It Works & Why Each Decision Was Made

### 1. Pure Graph Adapter & Immutable Subgraph Merging (`graph-adapter.ts`)

- **How:** `subgraphToCytoscapeElements()` translates `GraphSubgraph` nodes and edges into Cytoscape `ElementDefinition[]`, assigning distinct colors and shapes per ontology type (`Book`, `Author`, `Narrator`, `Genre`, `Series`, `Site`), marking seed rings, styling bonus `LINKS_TO` crawl edges with dashed blue lines, and filtering out any dangling edges whose endpoints are missing from `nodes`. `mergeSubgraphs()` immutably merges newly expanded neighborhoods while deduplicating nodes, edges, seed IDs, and edge provenance spans.
- **Why:** Keeping graph transformation logic outside React components allows full Vitest unit testing in Node without needing a browser DOM or Canvas polyfill, and prevents Cytoscape runtime errors on partial subgraphs.

### 2. XSS-Safe Inline Citation Parsing (`citations.ts`)

- **How:** `parseCitedAnswer(answer, validSourceIndices)` splits an answer string into inert `{ type: 'text' }` and `{ type: 'citation', sourceIndex, raw }` segments, leaving arbitrary HTML tags or unrecognized `[99]` tokens as plain text. Clicking a `[N]` badge highlights and scrolls directly to Verified Citation card `#N`.
- **Why:** Rendering LLM output through `dangerouslySetInnerHTML` would introduce XSS risks from scraped web content. Tokenizing into React text spans and button elements keeps rendering completely safe while making citations interactive.

### 3. Extended Nginx Proxy Timeouts (`nginx.conf`)

- **How:** Added `proxy_read_timeout 180s;` and `proxy_send_timeout 180s;` to the `/api/` reverse proxy block in `apps/web/nginx.conf`.
- **Why:** Local `qwen2.5:7b` synthesis + optional LLM reranking on `/ask` can occasionally exceed Nginx's default 60-second proxy timeout when running on CPU or cold-starting Ollama models.

---

## Verification Results

- `npm run build` (`tsc` across all workspaces + `vite build` for `@scraper/web`): passed
- `npm run typecheck`: passed (0 errors)
- `npm run lint`: passed (0 warnings/errors)
- `npm run format:check`: passed
- `npm run test:coverage`: **46/46 test files, 211/211 tests passed** (`89.32%` statements/lines, `82.89%` branches, `88.85%` functions; `citations.ts` 100% lines, `graph-adapter.ts` 100% lines, `client.ts` 88.3% lines)

---

## Try It Yourself

```powershell
# 1) Start the Phase 2 UI dev server (proxies /api -> http://localhost:3000)
npm run dev --workspace=@scraper/web

# 2) Or run only the Web UI unit tests
npx vitest run apps/web/tests/
```

1. Sign in as `admin@example.com`, open **Dashboard**, and trigger **RAG & KG Re-Indexing** (with `Import page_links edges` checked) if chunks/nodes haven't been indexed yet.
2. Open **Search & Browse**, toggle **Hybrid FTS + Vector (Phase 2)**, and compare `compact` vs `broad` chunk rankings with `LLM Rerank`.
3. Open **Ask (RAG / GraphRAG)**, ask a multi-hop question in **GraphRAG** mode, click an inline `[1]` citation badge, then click **Open in Graph Explorer** to expand neighbor nodes and inspect edge provenance spans.
