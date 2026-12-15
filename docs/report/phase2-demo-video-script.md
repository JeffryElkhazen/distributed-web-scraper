# Phase 2 Narrated Demo Video Script (<= 10 Minutes)

Target runtime: **~9 minutes** (leaves a comfortable buffer under the 10-minute cap).

---

## Pre-Recording Checklist

1. Docker Desktop & Ollama running with both local models pulled:
   ```powershell
   ollama pull qwen2.5:7b
   ollama pull nomic-embed-text
   docker compose up -d --build
   ```
2. Corpus seeded, indexed (`compact` + `broad` + `page_links`), and evaluated:
   ```powershell
   npm run seed:phase2 -- --index
   npm run eval:phase2
   npm run audit:merges
   npm run dump:db
   ```
3. Browser tabs open:
   - Tab 1: `http://localhost:8080` (Web UI, signed in as `admin@example.com`)
   - Tab 2: `http://localhost:3000/docs` (Swagger / OpenAPI 2.0.0)
4. Terminal pane visible for queue logs, `eval/summary.md`, and `exports/phase2-db-dump.sql`.

---

## Timed Walkthrough

### [0:00 – 1:00] 1. Architecture & Phase 2 Stack Overview

- **Show:** `docker compose ps` (`postgres` on `pgvector/pgvector:pg16`, `redis`, `api`, `worker`, `web`, `test-server`) and Swagger UI at `http://localhost:3000/docs` highlighting the new `RAG Search`, `RAG QA`, `Knowledge Graph`, and `Indexing` tags.
- **Narrate:** Declare **Track 1 — GraphRAG** plus both bonuses (**LLM Re-ranking** and **Phase 1 `page_links` edges**). Explain the swappable `ModelProvider` (`qwen2.5:7b` + `nomic-embed-text` locally via Ollama, swappable to OpenAI via env vars).

### [1:00 – 2:15] 2. Queued Workers, Content-Hash Cache & Cost Telemetry

- **Show:** Web UI **Dashboard** (`Phase 2 RAG & Knowledge Graph Telemetry` + `RAG & KG Re-Indexing`).
- **Action:** Trigger an admin re-index (`compact` profile, `Import page_links edges` checked) and show `202 Accepted` + `rag-index-jobs` and `kg-extract-jobs` counters updating in real time—never blocking HTTP requests.
- **Point out:** Active chunks (`compact` vs `broad`), KG node/edge/alias/merge counts, **Model Cache Hit Rate**, and **Estimated Cost vs Hosted-Equivalent Cost** (`$0.0000` local).

### [2:15 – 3:30] 3. Hybrid Search (`FTS + pgvector RRF`) & Bonus Re-Ranking

- **Show:** Open **Search & Browse**, toggle **Hybrid FTS + Vector (Phase 2)**.
- **Action:** Search `"Huckleberry Finn Mark Twain"` first with `compact` (`rerank=false`), then switch to `broad` and enable **LLM Rerank**.
- **Point out:** Heading breadcrumbs (`heading_path`), table-safe chunk preservation, and `RRF`, `KW #`, `Vec #`, and `Rerank` score badges.

### [3:30 – 5:45] 4. Ask Page: Cited RAG, Multi-Source, Multi-Hop GraphRAG & Refusal

- **Show:** Open **Ask (RAG / GraphRAG)**:
  1. **Multi-source RAG (`mode="rag"`):** Ask _"Compare Mark Twain's 'The Adventures of Huckleberry Finn' across LibriVox and Standard Ebooks."_ Click inline `[1]` and `[2]` citation pills to jump straight to Verified Citations (`librivox` + `standardebooks`).
  2. **Multi-hop GraphRAG (`mode="graph"`, `depth=2`):** Ask _"Which narrator read both Travel & Geography audiobooks written by Frank G. Carpenter on LibriVox?"_ or _"Which narrators read Rudyard Kipling's 'The Power of the Dog' and Christmas Carol Collection 2019?"_ Show the answer, verified citations, and embedded Cytoscape subgraph preview.
  3. **Unanswerable Refusal:** Ask _"What is the ISBN and GBP price of 'Martian Sourdough Baking: 2099 Edition'?"_ Show the amber **Refused — Insufficient Evidence** banner with zero hallucinated citations.

### [5:45 – 7:30] 5. Interactive Cytoscape.js Graph Explorer

- **Action:** Click **Open in Graph Explorer** from the GraphRAG answer (or search `Rudyard Kipling` / `H. G. Wells` directly).
- **Demonstrate:**
  - Color- and shape-coded ontology nodes (`Book`, `Author`, `Narrator`, `Genre`, `Series`, `Site`).
  - Toggle **Include page_links (LINKS_TO)** to show dashed crawl-link edges alongside ontology edges.
  - Click a node and click **Expand Neighbors** to merge another hop into the canvas; switch layouts (`CoSE` / `Hierarchy`).
  - Click an edge in the graph to inspect its **Provenance Evidence** (`span`, `v1`, `sourceUrl`) and click **Open Document** to verify the underlying cleaned page.

### [7:30 – 8:30] 6. Versioned Re-Indexing & KG Evidence Pruning

- **Action:** In terminal, bump `http://test-server:4000/mutable/book-1` (`curl.exe -X POST http://localhost:4000/admin/mutable/book-1/bump`), run an incremental crawl or re-index, and show `v1` chunks deactivated (`is_active = false`), `v2` chunks active, and stale `kg_evidence` pruned without leaking outdated prices.

### [8:30 – 9:15] 7. Evaluation (`eval/summary.md`), 20-Merge Audit & DB Dump

- **Show:** Terminal output of `eval/summary.md` (30 questions across all 5 categories, comparing `compact`, `broad`, `rerank`, and `graphrag`), `eval/merge-audit.json` (20+ checked entity merges), and `exports/phase2-db-dump.sql`.
