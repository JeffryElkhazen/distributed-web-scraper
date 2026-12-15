# Phase 2 Part B Evaluation Suite

## Dataset (`eval/questions.json`)

30 ground-truth questions verified directly against the scraped Books & Literature corpus (`exports/sample-export.json`):

| Category       | Count | Focus                                                                          |
| :------------- | :---: | :----------------------------------------------------------------------------- |
| `single_fact`  |  10   | Exact prices, UPCs, stock counts, runtimes, chapters, and word counts          |
| `multi_source` |   6   | Cross-site synthesis across `books-toscrape`, `librivox`, and `standardebooks` |
| `multi_hop`    |   8   | 2–3 hop chains linking Authors, Books, Narrators, Genres, and co-authors       |
| `listing`      |   2   | Multi-item catalog listings with attributes                                    |
| `unanswerable` |   4   | Out-of-corpus / cross-site traps requiring explicit refusal                    |

## Scoring Rubric (`packages/rag/src/eval/metrics.ts`)

- **`Recall@5`**: Fraction of `expectedSourceUrls` appearing in the top-5 unique retrieved source URLs.
- **`Answer Correctness`**:
  - Answerable questions: `refused === false`, at least 1 verified citation attached, and `>= 75%` of `expectedFacts` present after numeric comma normalization (`211,202` == `211202`).
  - Unanswerable questions: `refused === true` (true refusal vs hallucination).
- **10-Question Human Agreement (`eval/hand-checks.json`)**: After a live run, mark `humanCorrect: true | false` on the 10 priority questions and re-run `npm run eval:phase2` to compute agreement rate and false-positive/negative counts.

## Live Evaluation Commands

```powershell
# 1. Start Docker stack + Ollama (with qwen2.5:7b and nomic-embed-text pulled)
docker compose up -d --build

# 2. Seed PostgreSQL from exports/sample-export.json and enqueue compact + broad RAG + KG indexing
npm run seed:phase2 -- --index

# 3. Wait for rag-index-jobs and kg-extract-jobs queues to drain, then run all 4 configs:
npm run eval:phase2

# 4. Export 20+ entity-resolution merge audits and database dump
npm run audit:merges
npm run dump:db
```
