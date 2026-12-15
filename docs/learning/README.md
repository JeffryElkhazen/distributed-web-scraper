# Learning Documentation — Task-by-Task Guide

This folder documents **how** each task in the Distributed Web Scraper (Phase 1) was built and **why** every architectural and code decision was made. Each guide also maps directly to the required sections of the final project report.

## Completed Tasks

- [Task 0 — Theme, Site Selection & Compliance Audit](./task-00-sites-and-compliance.md)
- [Task 1 — Environment Setup, Docker Compose & CI Pipeline](./task-01-environment-setup.md)
- [Task 2 — Database Schema, Versioning & Zod Validation](./task-02-database-and-validation.md)
- [Task 3 — Scraping Engine, Politeness & Structured Cleaning](./task-03-scraping-engine.md)
- [Task 4 — Local Fault & Benchmark Test Server](./task-04-test-server.md)
- [Task 5 — Distributed Queue, Stateless Workers & Fault Tolerance](./task-05-distributed-workers.md)
- [Task 6 — Site Adapters (Sites A, B, C) & Sample Data Export](./task-06-site-adapters-and-export.md)
- [Task 7 — Authenticated REST API, RBAC & Full-Text Search](./task-07-rest-api-and-fts.md)
- [Task 8 — Web UI Dashboard (React + Vite)](./task-08-web-ui.md)
- [Task 9 — Scaling Benchmark & Queue-Length Autoscaler (Bonus)](./task-09-benchmark-and-autoscaler.md)
- [Task 10 — Final Report, README & Demo Video Preparation](./task-10-report-and-deliverables.md)

## Report & Demo Deliverables

- [Final Phase 1 Report Draft (all 7 sections)](../report/phase1-report.md)
- [Narrated Demo Video Script (<= 10 minutes)](../report/demo-video-script.md)

## Phase 2 — RAG & GraphRAG Tasks

- [Task 2.0 — Phase 1 Gap Fixes, Track Declaration & `pgvector` + Ollama Infra](./phase2-task-00-gap-fixes-and-infra.md)
- [Task 2.1 — Swappable Model Provider (`packages/llm`), Prompt Loader, Content-Hash Cache & Cost Ledger](./phase2-task-01-model-provider-and-cache.md)
- [Task 2.2 — Structure-Aware Chunker & Two-Setting Profiles (`packages/rag`)](./phase2-task-02-structure-aware-chunking.md)
- [Task 2.3 — `pgvector` Schema Migration, Chunk Repository & Versioned Re-Indexing](./phase2-task-03-pgvector-and-reindexing.md)
- [Task 2.4 — Queued Embedding & Indexing Worker Pipeline (BullMQ + Retries + DLQ)](./phase2-task-04-queued-embedding-worker.md)
- [Task 2.5 — Hybrid Retrieval (FTS + `pgvector` RRF) & Bonus Re-Ranking (+4 pts)](./phase2-task-05-hybrid-retrieval-and-reranking.md)
- [Task 2.6 — Grounded Cited Answer Generator, Citation Verification & Multi-Source Refusals](./phase2-task-06-cited-answers-and-refusals.md)
- [Task 2.7 — Books & Literature Ontology (`graph/ontology.md`) & PostgreSQL Graph Schema](./phase2-task-07-ontology-and-kg-schema.md)
- [Task 2.8 — Hybrid KG Extraction (Phase 1 Selector Reuse + Validated LLM JSON) & Worker Queue](./phase2-task-08-hybrid-kg-extraction.md)
- [Task 2.9 — Entity Resolution, Alias Merging, Versioned Pruning & Bonus `page_links` Edges (+4 pts)](./phase2-task-09-entity-resolution-and-pruning.md)
- [Task 2.10 — GraphRAG Retrieval (`WITH RECURSIVE` Multi-Hop Traversal) & Cited Subgraph Answers](./phase2-task-10-graphrag-traversal.md)
- [Task 2.11 — Phase 2 REST API Endpoints & OpenAPI Docs (`apps/api`)](./phase2-task-11-rest-api.md)
- [Task 2.12 — Phase 2 Web UI: Ask Page, Hybrid Search & Interactive Cytoscape.js Graph View (`apps/web`)](./phase2-task-12-web-ui.md)
- [Task 2.13 — Part B Evaluation (30 Checked Questions), Comparisons, DB Dump, Report & Video Script](./phase2-task-13-evaluation-and-deliverables.md)
