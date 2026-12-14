# Phase 2, Task 2.6 — Grounded Cited Answer Generator, Citation Verification & Multi-Source Refusals

## Goal

Build the end-to-end grounded RAG Q&A pipeline (`packages/rag/src/qa/`) that synthesizes answers exclusively from retrieved chunks, enforces multi-site context diversity, strips any citation references not present in the retrieved set, and refuses honestly when evidence is absent or insufficient.

---

## Files Created & Modified

| Package / Path     | File                                           | Purpose                                                                                                                      |
| :----------------- | :--------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| **`prompts/`**     | `rag-answer.md`                                | Versioned (`1.0`) grounded Q&A prompt requiring inline `[1]` markers, multi-source synthesis, and explicit JSON refusals     |
| **`packages/rag`** | `src/qa/types.ts`                              | Zod schemas (`ragAskInputSchema`, `rawRagLlmResponseSchema`), `VerifiedCitation`, and `RagAnswerResult` contracts            |
| **`packages/rag`** | `src/qa/context-selector.ts`                   | `selectDiverseContextChunks()` (ensures multi-site representation when unfiltered) and `formatContextPassages()`             |
| **`packages/rag`** | `src/qa/citation-verifier.ts`                  | `verifyAndNormalizeCitations()` stripping unretrieved citations/inline `[N]` markers and hydrating valid inline citations    |
| **`packages/rag`** | `src/qa/rag-answer-service.ts`, `src/index.ts` | `createRagAnswerService()` combining hybrid retrieval, pre-LLM refusal guard, `chatJson`, and citation verification          |
| **`packages/rag`** | `tests/rag-qa.test.ts`                         | 6 unit tests verifying valid citations, hallucinated `[N]` removal, multi-site synthesis, pre-LLM refusal, and model refusal |

---

## Grounded Q&A & Citation Verification Pipeline

```mermaid
flowchart LR
    Q["Question + Optional Site"] --> Ret["HybridRetriever (RRF + Optional Rerank)"]
    Ret --> Div["selectDiverseContextChunks() (Cross-Site Pass)"]
    Div -->|Empty or weak vector-only| RefPre["Pre-LLM Refusal (refused=true, citations=[])"]
    Div -->|Sufficient evidence| LLM["ModelProvider.chatJson(prompts/rag-answer.md)"]
    LLM --> Ver["verifyAndNormalizeCitations()"]
    Ver -->|Strip non-retrieved [N] & check remaining| Out["Grounded Answer + Verified Source URLs or Refusal"]
```

---

## How It Works & Why Each Decision Was Made

### 1. Programmatic Citation Verification (`verifyAndNormalizeCitations`)

- **Problem:** Even with strict prompting, smaller local models (`7B`) sometimes invent a plausible-looking citation like `[7]` when only 5 chunks were supplied, or copy a `[1]` into the text without adding it to `citations[]`.
- **Solution:**
  1. Every entry in `rawCitations` and every inline `[N]` marker in `answer` is checked against `1 <= N <= retrievedChunks.length`.
  2. Out-of-range markers are stripped from both `answer` and `citations[]`, incrementing `removedInvalidCitations`.
  3. Valid inline `[N]` markers omitted from `citations[]` are hydrated with the chunk's authoritative `sourceUrl`, `site`, `documentId`, `documentVersion`, and fallback snippet.
  4. If zero valid citations remain when `refused === false`, the response is converted to a safe refusal (`INSUFFICIENT_EVIDENCE_MESSAGE`).

### 2. Multi-Source Site Diversity (`selectDiverseContextChunks`)

- **How:** When no single `site` filter is requested, `selectDiverseContextChunks` selects the highest-ranked chunk from each distinct `site` first before filling the remaining context slots by rank.
- **Why:** If one site (e.g., `librivox`) has 5 slightly higher-scoring chunks than `standardebooks`, a pure `topK = 4` slice would starve the LLM of `standardebooks` evidence on cross-site comparison questions (_"How do two catalogs differ on Moby-Dick?"_).

### 3. Two-Layer Refusal Handling

- **Pre-Generation Gate:** If retrieval returns `0` chunks or only low-similarity vector-only matches (`vectorScore < minVectorScore` and no keyword hit), we refuse immediately without paying LLM latency or risking hallucination.
- **Model Refusal Gate:** If retrieved chunks are topically close (e.g., CS 450 catalog page) but don't contain the requested fact (e.g., tuition), the LLM sets `"refused": true` and `verifyAndNormalizeCitations` clears `citations` to `[]`.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all passed
- `npm run test:coverage` passed across all 34 test files (159 tests total, including 6 new grounded Q&A tests) with 80%+ global coverage

---

## Try It Yourself

```bash
# Run the grounded cited Q&A unit tests
npx vitest run packages/rag/tests/rag-qa.test.ts
```
